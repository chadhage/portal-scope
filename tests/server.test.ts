import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createServer, get as httpGet, request as httpRequest } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startCockpit, runningCockpit, runInteractiveAzureCli, runInteractivePac } from "../cockpit/server.ts";
import { credentialFor, discoverSites } from "../cockpit/collect.ts";
import { readSource } from "../cockpit/source.ts";
import type { Mission, Target } from "../cockpit/types.ts";

async function fixture(t: { after(fn: () => Promise<void>): void }, signIn?: (directory: string | undefined, tenantId?: string) => Promise<void>,
  signInPac?: (environment: string) => Promise<void>) {
  const directory = await mkdtemp(resolve(".server-test-"));
  const previous = process.env.AZURE_CONFIG_DIR;
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [],
    ...(signIn ? { signIn } : {}), ...(signInPac ? { signInPac } : {}) });
  t.after(async () => {
    try { await cockpit.close(); } finally {
      if (previous === undefined) delete process.env.AZURE_CONFIG_DIR;
      else process.env.AZURE_CONFIG_DIR = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });
  const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
  const get = (path: string, extra: Record<string, string> = {}) => fetch(cockpit.origin + path, { headers: { ...headers, ...extra } });
  const post = (path: string, value: unknown, extra: Record<string, string> = {}) =>
    fetch(cockpit.origin + path, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(value) });
  const put = (path: string, value: unknown) =>
    fetch(cockpit.origin + path, { method: "PUT", headers, body: JSON.stringify(value) });
  const del = (path: string) => fetch(cockpit.origin + path, { method: "DELETE", headers });
  return { cockpit, directory, headers, get, post, put, del };
}

test("duplicate concurrent source uploads are rejected without internal errors", async t => {
  const { cockpit, post, headers } = await fixture(t);
  const created = await post("/api/source-imports", {});
  const { id } = await created.json() as { id: string };
  const upload = () => fetch(`${cockpit.origin}/api/source-imports/${id}?path=page.js`, {
    method: "PUT", headers: { ...headers, "Content-Type": "application/octet-stream" }, body: Buffer.alloc(100_000),
  });
  const results = await Promise.all([upload(), upload(), upload()]);
  assert.deepEqual(results.map(result => result.status).sort(), [201, 422, 422]);
});

test("an incomplete local request does not hold the global write queue", async t => {
  const { cockpit, post } = await fixture(t);
  const stalled = httpRequest(`${cockpit.origin}/api/missions/${randomUUID()}/local/verify`, {
    method: "POST", headers: { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json", "Content-Length": "100" },
  });
  stalled.on("error", () => {});
  stalled.write("{");
  t.after(() => stalled.destroy());
  await new Promise(resolve => setTimeout(resolve, 100));
  const response = await Promise.race([
    post("/api/environment-assessments", { administrativeInventoryId: randomUUID() }),
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("write queue blocked")), 3000)),
  ]);
  assert.equal(response.status, 404);
});

test("damaged private state identifies the record instead of reporting malformed request JSON", async t => {
  const { directory, get } = await fixture(t);
  await writeFile(join(directory, "targets.json"), '[{"id":');
  const response = await get("/api/state");
  assert.equal(response.status, 500);
  assert.match((await response.json() as { error: string }).error, /targets\.json.*damaged.*backup/i);
});

test("a missing UI build is reported with the command that creates it", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-unbuilt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cockpit = await startCockpit({ root: directory, port: 0, dataDirectory: join(directory, "data"), toolCapabilities: [] });
  try {
    const page = await fetch(`${cockpit.origin}/`);
    assert.equal(page.status, 404);
    assert.match((await page.json() as { error: string }).error, /npm run build/);
    assert.equal((await fetch(`${cockpit.origin}/missing.js`)).status, 404);
  } finally { await cockpit.close(); }
});

test("damaged lock records give safe manual recovery guidance", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-lock-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, "server.lock"), "");
  await assert.rejects(startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] }),
    /server\.lock.*damaged.*stop all PortalScope/i);
});

test("Power Platform CLI sign-in is explicit, environment-bound and serialized", async t => {
  let release!: () => void;
  let started!: () => void;
  const ready = new Promise<void>(resolveReady => { started = resolveReady; });
  const calls: string[] = [];
  const { post } = await fixture(t, undefined, async environment => {
    calls.push(environment);
    await new Promise<void>(resolveSignIn => { release = resolveSignIn; started(); });
  });
  t.after(() => release?.());
  const orgUrl = "https://fixture.crm.dynamics.com";
  assert.equal((await post("/api/auth/pac-login", { confirmed: false, orgUrl })).status, 422);
  const first = post("/api/auth/pac-login", { confirmed: true, orgUrl });
  await ready;
  assert.equal((await post("/api/auth/pac-login", { confirmed: true, orgUrl })).status, 409);
  release();
  assert.equal((await first).status, 200);
  assert.deepEqual(calls, [orgUrl]);
});

test("Windows Power Platform CLI sign-in uses an interactive console", { skip: process.platform !== "win32" }, async t => {
  const directory = await mkdtemp(resolve(".pac-login-test-"));
  const previous = process.env.PORTALSCOPE_TEST_FILE;
  const output = join(directory, "fixture.json");
  process.env.PORTALSCOPE_TEST_FILE = output;
  t.after(async () => {
    if (previous === undefined) delete process.env.PORTALSCOPE_TEST_FILE;
    else process.env.PORTALSCOPE_TEST_FILE = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const command = join(directory, "fixture pac.cmd");
  await writeFile(command, [
    "@echo off",
    'set "PORTALSCOPE_TEST_ARGS=%*"',
    `powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$data = @{ inputRedirected = [Console]::IsInputRedirected; args = $env:PORTALSCOPE_TEST_ARGS }; [IO.File]::WriteAllText($env:PORTALSCOPE_TEST_FILE, ($data | ConvertTo-Json -Compress))"`,
    "exit /b 0",
  ].join("\r\n"));
  await runInteractivePac(command, "https://fixture.crm.dynamics.com");
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), {
    inputRedirected: false, args: "auth create --environment https://fixture.crm.dynamics.com",
  });
});

test("workspace preparation requires authentication and uses the selected local directory", async t => {
  const { cockpit, post } = await fixture(t);
  const directory = await realpath(await mkdtemp(join(tmpdir(), "portalscope-api-workspace-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const unauthorized = await fetch(`${cockpit.origin}/api/workspaces`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "existing", directory }),
  });
  assert.equal(unauthorized.status, 401);
  const prepared = await post("/api/workspaces", { kind: "existing", directory });
  assert.equal(prepared.status, 201);
  assert.equal((await prepared.json() as { directory: string }).directory, directory);
  assert.equal((await post("/api/workspaces", { kind: "git", directory: join(directory, "nested"), remote: "https://u:password@example.com/repo" })).status, 422);
});

test("Azure CLI sign-in uses the configured profile and prevents simultaneous attempts", async t => {
  let release: (() => void) | undefined;
  let markStarted!: () => void;
  const started = new Promise<void>(resolveStarted => { markStarted = resolveStarted; });
  const calls: { directory: string | undefined; tenantId: string | undefined }[] = [];
  const { post } = await fixture(t, async (profile, tenantId) => {
    calls.push({ directory: profile, tenantId });
    await new Promise<void>(resolveSignIn => { release = resolveSignIn; markStarted(); });
  });
  t.after(() => { release?.(); });
  const tenantId = randomUUID();
  const first = post("/api/auth/login", { confirmed: true, tenantId });
  await started;
  const second = await post("/api/auth/login", { confirmed: true });
  assert.equal(second.status, 409);
  assert.ok(release);
  release();
  const completed = await first;
  assert.equal(completed.status, 200);
  assert.equal((await completed.json() as { signedIn: boolean }).signedIn, true);
  assert.deepEqual(calls, [{ directory: process.env.AZURE_CONFIG_DIR, tenantId }]);
});

test("discovery credentials reuse the existing Azure CLI profile without interactive login", { skip: process.platform !== "win32" }, async t => {
  const directory = await mkdtemp(resolve(".existing-azure-session-"));
  const previous = { path: process.env.PATH, profile: process.env.AZURE_CONFIG_DIR, output: process.env.PORTALSCOPE_TEST_FILE };
  t.after(async () => {
    if (previous.path === undefined) delete process.env.PATH; else process.env.PATH = previous.path;
    if (previous.profile === undefined) delete process.env.AZURE_CONFIG_DIR; else process.env.AZURE_CONFIG_DIR = previous.profile;
    if (previous.output === undefined) delete process.env.PORTALSCOPE_TEST_FILE; else process.env.PORTALSCOPE_TEST_FILE = previous.output;
    await rm(directory, { recursive: true, force: true });
  });
  const output = join(directory, "invocation.txt");
  await writeFile(join(directory, "az.cmd"), [
    "@echo off",
    '> "%PORTALSCOPE_TEST_FILE%" echo profile=%AZURE_CONFIG_DIR%',
    '>> "%PORTALSCOPE_TEST_FILE%" echo args=%*',
    'echo {"accessToken":"fixture-token","expires_on":4102444800}',
    "exit /b 0",
  ].join("\r\n"));
  process.env.PATH = `${directory};${previous.path ?? ""}`;
  process.env.PORTALSCOPE_TEST_FILE = output;
  for (const profile of [undefined, join(directory, "custom-profile")]) {
    if (profile === undefined) delete process.env.AZURE_CONFIG_DIR; else process.env.AZURE_CONFIG_DIR = profile;
    const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: join(directory, "data"), toolCapabilities: [],
      discover: connection => discoverSites(connection, credentialFor(connection), async (input, init) => {
        assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer fixture-token");
        const path = new URL(String(input)).pathname;
        if (path.includes("mspp_website")) return new Response(null, { status: 404 });
        if (path.includes("EntityDefinitions")) return Response.json({ EntitySetName: "adx_websites", PrimaryIdAttribute: "adx_websiteid" });
        assert.ok(path.endsWith("/adx_websites"));
        return Response.json({ value: [{ adx_websiteid: "fixture-site", adx_name: "Fixture website" }] });
      }),
    });
    try {
      assert.equal(process.env.AZURE_CONFIG_DIR, profile);
      const response = await fetch(`${cockpit.origin}/api/sites`, { method: "POST",
        headers: { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ orgUrl: "https://fixture.crm.dynamics.com", credential: "azure-cli" }) });
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json() as { sites: unknown }).sites,
        [{ id: "fixture-site", name: "Fixture website", dataModel: "standard" }]);
      const invocation = await readFile(output, "utf8");
      assert.match(invocation, /args="account" "get-access-token" .*"--resource" "https:\/\/fixture\.crm\.dynamics\.com"/i);
      assert.equal(invocation.split(/\r?\n/)[0], `profile=${profile ?? ""}`);
    } finally { await cockpit.close(); }
    assert.equal(process.env.AZURE_CONFIG_DIR, profile);
  }
});

test("timed-out Azure CLI sign-in remains locked until the console closes", async t => {
  let release: (() => void) | undefined;
  let markStarted!: () => void;
  let shouldComplete = false;
  const started = new Promise<void>(resolveStarted => { markStarted = resolveStarted; });
  const { post } = await fixture(t, async () => {
    if (shouldComplete) return;
    await new Promise<void>(resolveSignIn => { release = resolveSignIn; markStarted(); });
  });
  t.after(() => { release?.(); });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const first = post("/api/auth/login", { confirmed: true });
  await started;
  t.mock.timers.tick(180000);
  const timedOut = await first;
  assert.equal(timedOut.status, 504);
  assert.match((await timedOut.json() as { error: string }).error, /complete or close/i);
  assert.equal((await post("/api/auth/login", { confirmed: true })).status, 409);
  assert.ok(release);
  shouldComplete = true;
  release();
  await new Promise(resolveWait => setImmediate(resolveWait));
  assert.equal((await post("/api/auth/login", { confirmed: true })).status, 200);
});

test("Windows Azure CLI sign-in runs in a console with the selected profile and tenant", { skip: process.platform !== "win32" }, async t => {
  const directory = await mkdtemp(resolve(".login-test-"));
  const previous = process.env.PORTALSCOPE_TEST_FILE;
  const output = join(directory, "fixture.json");
  process.env.PORTALSCOPE_TEST_FILE = output;
  t.after(async () => {
    if (previous === undefined) delete process.env.PORTALSCOPE_TEST_FILE;
    else process.env.PORTALSCOPE_TEST_FILE = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const command = join(directory, "fixture cli (local).cmd");
  await writeFile(command, [
    "@echo off",
    'set "PORTALSCOPE_TEST_ARGS=%*"',
    `powershell.exe -NoLogo -NoProfile -NonInteractive -Command "$data = @{ inputRedirected = [Console]::IsInputRedirected; outputRedirected = [Console]::IsOutputRedirected; profile = $env:AZURE_CONFIG_DIR; selector = $env:AZURE_CORE_LOGIN_EXPERIENCE_V2; args = $env:PORTALSCOPE_TEST_ARGS }; [IO.File]::WriteAllText($env:PORTALSCOPE_TEST_FILE, ($data | ConvertTo-Json -Compress))"`,
    "echo WARNING: fixture warning 1>&2",
    "exit /b 0",
  ].join("\r\n"));
  const tenantId = randomUUID();
  const profile = join(directory, "private profile");
  await runInteractiveAzureCli(command, profile, tenantId);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), {
    inputRedirected: false, outputRedirected: false, profile, selector: "off",
    args: `login --allow-no-subscriptions --output none --tenant ${tenantId}`,
  });
  await writeFile(command, "@echo off\r\nexit /b 23\r\n");
  await assert.rejects(runInteractiveAzureCli(command, profile));
  await assert.rejects(runInteractiveAzureCli(join(directory, "missing.cmd"), profile));
});

const targetInput = (environment: "uat" | "prod" = "uat") => ({
  name: "API fixture", environment, orgUrl: "https://fixture.crm.dynamics.com",
  siteUrl: "https://fixture.powerappsportals.com", siteId: randomUUID(),
});
const storedMission = (target: Target, status: Mission["status"], phase: Mission["phase"]): Mission => ({
  id: randomUUID(), mode: "live", target, status, phase, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
});

test("HTTP boundaries enforce host, key, origin, JSON and route validation", async t => {
  const { cockpit, get, post, headers } = await fixture(t);
  const health = await fetch(cockpit.origin + "/health");
  assert.deepEqual(await health.json(), { status: "ready", service: "power-pages-cockpit" });
  assert.equal(health.headers.get("x-frame-options"), "DENY");
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  const notice = await fetch(cockpit.origin + "/disclaimer");
  assert.equal(notice.status, 200);
  assert.equal(await notice.text(), await readFile("DISCLAIMER.md", "utf8"));
  assert.match(notice.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.equal((await fetch(cockpit.origin + "/api/state")).status, 401);
  const hostStatus = await new Promise<number | undefined>((resolveStatus, reject) => {
    httpGet(cockpit.origin + "/health", { headers: { Host: "attacker.invalid" } }, response => {
      response.resume();
      resolveStatus(response.statusCode);
    }).on("error", reject);
  });
  assert.equal(hostStatus, 403);
  assert.equal((await get("/api/state", { Origin: "https://attacker.invalid" })).status, 403);
  assert.equal((await get("/api/state", { Origin: cockpit.origin })).status, 200);
  assert.equal((await get("/api/state", { Origin: `http://localhost:${new URL(cockpit.origin).port}` })).status, 200);
  assert.equal((await get("/api/state?history=bad")).status, 422);
  assert.equal((await get("/api/unknown")).status, 404);
  assert.equal((await fetch(cockpit.origin + "/api/targets", { method: "POST", headers: { Authorization: headers.Authorization }, body: "{}" })).status, 415);
  assert.equal((await fetch(cockpit.origin + "/api/targets", { method: "POST", headers, body: "{" })).status, 400);
  assert.equal((await post("/api/targets", { name: "bad" })).status, 422);
  assert.equal((await post("/api/sites", { orgUrl: "http://invalid" })).status, 422);
  assert.equal((await post("/api/auth/login", { confirmed: false })).status, 422);
  const tooLarge = await fetch(cockpit.origin + "/api/targets", { method: "POST", headers, body: JSON.stringify({ data: "x".repeat(1024 * 1024) }) });
  assert.equal(tooLarge.status, 413);
  assert.match((await tooLarge.json() as { error: string }).error, /1 MB/);
  assert.equal((await fetch(cockpit.origin + "/health", { method: "POST" })).status, 405);
});

test("local source directory uploads are bounded, path-safe, and attached to the target", async t => {
  const { cockpit, post, headers } = await fixture(t);
  const started = await post("/api/source-imports", {});
  assert.equal(started.status, 201);
  const { id } = await started.json() as { id: string };
  const upload = (path: string, text: string) => fetch(`${cockpit.origin}/api/source-imports/${id}?path=${encodeURIComponent(path)}`, {
    method: "PUT",
    headers: { Authorization: headers.Authorization, "Content-Type": "application/octet-stream" },
    body: text,
  });
  for (const path of ["../outside.js", "folder\\outside.js", ".hidden/file.js", "node_modules/file.js",
    "CON.txt", "folder/name. ", "folder/(..)/outside.js"]) {
    assert.equal((await upload(path, "bad")).status, 422, path);
  }
  const exportPath = "site/weblink-sets/fixture-web-link-set(default)/Fixture-Web-Link-Set(Default).en-US.weblinkset.weblink.yml";
  assert.equal((await upload(exportPath, "name: fixture")).status, 201);
  assert.equal((await upload("site.js", "fetch('/_api/contacts?$select=firstname')")).status, 201);
  assert.equal((await upload("SITE.JS", "duplicate")).status, 422);
  assert.equal((await upload("large.js", "x".repeat(5 * 1024 * 1024 + 1))).status, 413);
  const chunked = await fetch(`${cockpit.origin}/api/source-imports/${id}?path=chunked.js`, {
    method: "PUT",
    headers: { Authorization: headers.Authorization, "Content-Type": "application/octet-stream" },
    body: new ReadableStream({ start(controller) {
      for (let index = 0; index < 6; index++) controller.enqueue(new Uint8Array(1024 * 1024));
      controller.close();
    } }),
    duplex: "half",
  } as RequestInit);
  assert.equal(chunked.status, 413);

  const created = await post("/api/targets", {
    ...targetInput(), sourceMode: "local", sourceImportId: id,
  });
  assert.equal(created.status, 201);
  const target = await created.json() as Target;
  assert.equal(target.sourcePath, cockpit.store.sourcePath(id));
  assert.equal(await readFile(join(target.sourcePath!, ...exportPath.split("/")), "utf8"), "name: fixture");
  const scan = await readSource(target.sourcePath!, []);
  assert.ok(scan.files.some(file => file.path === join(...exportPath.split("/"))));
  assert.equal(await readFile(join(target.sourcePath!, "site.js"), "utf8"), "fetch('/_api/contacts?$select=firstname')");
  assert.equal((await fetch(`${cockpit.origin}/api/source-imports/${id}`, {
    method: "DELETE", headers,
  })).status, 404);
});

test("targets can be edited before Review and become immutable when a mission reaches Review", async t => {
  const { cockpit, post, put, del } = await fixture(t);
  const created = await post("/api/targets", { ...targetInput(), sourceMode: "download", monitorMinutes: 30 });
  assert.equal(created.status, 201);
  const original = await created.json() as Target;
  const earlyFailure = storedMission(original, "FAILED", "scan");
  await cockpit.store.saveMission(earlyFailure);

  const update = {
    name: "Updated target", environment: "uat", orgUrl: original.orgUrl,
    siteUrl: "https://updated.powerappsportals.com", siteId: randomUUID(), dataModel: "enhanced",
    sourceMode: "download", credential: "default", tenantId: null, siteVersion: null, siteVersionEvidence: null,
  };
  const updatedResponse = await put(`/api/targets/${original.id}`, update);
  assert.equal(updatedResponse.status, 200);
  const updated = await updatedResponse.json() as Target;
  assert.equal(updated.id, original.id);
  assert.equal(updated.createdAt, original.createdAt);
  assert.equal(updated.monitorMinutes, 30);
  assert.equal(updated.name, update.name);
  assert.equal((await cockpit.store.mission(earlyFailure.id))?.target.name, original.name, "past mission snapshots stay unchanged");
  assert.equal((await put(`/api/targets/${updated.id}`, { ...update, sourceMode: "local", sourceImportId: randomUUID() })).status, 422,
    "an unknown replacement source is refused");

  const damaged = join(cockpit.store.directory, "missions", `${randomUUID()}.json`);
  await writeFile(damaged, "{");
  assert.equal((await put(`/api/targets/${updated.id}`, update)).status, 409, "damaged history blocks target changes");
  assert.equal((await del(`/api/targets/${updated.id}`)).status, 409);
  await rm(damaged);

  const running = storedMission(updated, "SCANNING", "scan");
  await cockpit.store.saveMission(running);
  assert.equal((await put(`/api/targets/${updated.id}`, update)).status, 409);
  await cockpit.store.saveMission({ ...storedMission(updated, "FAILED", "scan"), id: running.id });

  await cockpit.store.saveMission(storedMission(updated, "READY", "approve"));
  assert.equal((await put(`/api/targets/${updated.id}`, update)).status, 409);
  assert.equal((await del(`/api/targets/${updated.id}`)).status, 409);
  assert.equal((await cockpit.store.targets()).some(row => row.id === updated.id), true);
});

test("deleting an eligible target cascades missions, profiles, sessions, journeys, and owned source", async t => {
  const { cockpit, post, del, directory } = await fixture(t);
  const sourceImport = await post("/api/source-imports", {});
  const { id: importId } = await sourceImport.json() as { id: string };
  const upload = await fetch(`${cockpit.origin}/api/source-imports/${importId}?path=site.js`, {
    method: "PUT", headers: { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/octet-stream" },
    body: "fetch('/_api/contacts?$select=firstname');",
  });
  assert.equal(upload.status, 201);
  const created = await post("/api/targets", { ...targetInput(), sourceMode: "local", sourceImportId: importId });
  const target = await created.json() as Target;
  const ownedSource = target.sourcePath!;

  const externalSource = join(directory, "external-source");
  await mkdir(externalSource);
  await writeFile(join(externalSource, "site.js"), "external source");
  const otherCreated = await post("/api/targets", {
    ...targetInput(), name: "Other target", siteId: randomUUID(), sourceMode: "local", sourcePath: externalSource,
  });
  const otherTarget = await otherCreated.json() as Target;
  const deletedMission = storedMission(target, "FAILED", "scan");
  const keptMission = storedMission(otherTarget, "FAILED", "scan");
  await cockpit.store.saveMission(deletedMission);
  await cockpit.store.saveMission(keptMission);
  const profile = { id: randomUUID(), targetId: target.id, name: "Anonymous", roleIds: [], anonymous: true, status: "ANONYMOUS" as const };
  await cockpit.store.saveProfile(profile);
  await writeFile(cockpit.store.sessionPath(profile.id), JSON.stringify({ cookies: [], origins: [] }));
  await cockpit.store.saveJourney({
    id: randomUUID(), targetId: target.id, name: "Example journey", profileId: profile.id,
    isolatedNonproductionData: false, steps: [{ action: "visible", selector: "#main" }],
  });

  const response = await del(`/api/targets/${target.id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    deleted: true, targetId: target.id, missionsDeleted: 1, profilesDeleted: 1, journeysDeleted: 1,
    sourceCleanup: "deleted",
  });
  assert.deepEqual((await cockpit.store.targets()).map(row => row.id), [otherTarget.id]);
  assert.deepEqual((await cockpit.store.missions()).map(row => row.id), [keptMission.id]);
  assert.equal((await cockpit.store.profiles()).length, 0);
  assert.equal((await cockpit.store.journeys()).length, 0);
  await assert.rejects(readFile(cockpit.store.sessionPath(profile.id)), { code: "ENOENT" });
  await assert.rejects(readFile(join(ownedSource, "site.js")), { code: "ENOENT" });

  const externalDelete = await del(`/api/targets/${otherTarget.id}`);
  assert.equal(externalDelete.status, 200);
  assert.equal((await externalDelete.json() as { sourceCleanup: string }).sourceCleanup, "retained");
  assert.equal(await readFile(join(externalSource, "site.js"), "utf8"), "external source");
});

test("target profiles and journeys enforce target ownership and production safety", async t => {
  const { cockpit, get, post } = await fixture(t);
  const create = async (environment: "uat" | "prod") => {
    const response = await post("/api/targets", targetInput(environment));
    assert.equal(response.status, 201);
    return await response.json() as { id: string };
  };
  const uat = await create("uat"), prod = await create("prod");
  assert.equal((await post(`/api/targets/${randomUUID()}/watch`, { minutes: 15 })).status, 404);
  assert.equal((await post(`/api/targets/${uat.id}/watch`, { minutes: 5 })).status, 422);
  const watching = await post(`/api/targets/${uat.id}/watch`, { minutes: 15 });
  assert.equal((await watching.json() as { monitorMinutes: number }).monitorMinutes, 15);
  const profileResponse = await post(`/api/targets/${uat.id}/profiles`, { name: "Anonymous", anonymous: true });
  assert.equal(profileResponse.status, 201);
  const profile = await profileResponse.json() as { id: string; status: string };
  assert.equal(profile.status, "ANONYMOUS");
  const imported = await post(`/api/targets/${uat.id}/profiles`, { name: "Imported", storageState: {
    cookies: [], origins: [{ origin: "https://fixture.powerappsportals.com", localStorage: [{ name: "fixture", value: "fixture-session-secret-325" }] }],
  } });
  assert.equal(imported.status, 201);
  assert.equal((await imported.json() as { status: string }).status, "READY");
  const stateText = await (await get("/api/state")).text();
  assert.equal(stateText.includes("fixture-session-secret-325"), false);
  assert.equal((await post(`/api/profiles/${profile.id}/finish`, { confirmed: true, cancel: true })).status, 500);
  const storedProfile = (await cockpit.store.profiles()).find(row => row.id === profile.id)!;
  let finishCalls = 0;
  t.mock.method(cockpit.engine.runtime, "finish", async (id: string, cancel?: boolean) => {
    assert.equal(id, profile.id); assert.equal(cancel, true); finishCalls++;
    return { ...storedProfile, status: "CANCELLED" };
  });
  assert.equal((await post(`/api/profiles/${profile.id}/finish`, { confirmed: false, cancel: true })).status, 422);
  assert.equal(finishCalls, 0);
  const finished = await post(`/api/profiles/${profile.id}/finish`, { confirmed: true, cancel: true });
  assert.equal((await finished.json() as { status: string }).status, "CANCELLED");
  assert.equal(finishCalls, 1);
  const journey = { name: "Feature", profileId: profile.id, steps: [{ action: "visible", selector: "#feature" }] };
  assert.equal((await post(`/api/targets/${prod.id}/journeys`, journey)).status, 422);
  assert.equal((await post(`/api/targets/${uat.id}/journeys`, { ...journey, steps: [
    { action: "fill", selector: "#password", value: "not-a-secret" }, ...journey.steps,
  ] })).status, 422);
  const missingAssertion = await post(`/api/targets/${uat.id}/journeys`, { ...journey, steps: [
    { action: "goto", path: "/feature" },
  ] });
  assert.equal(missingAssertion.status, 422);
  assert.match((await missingAssertion.json() as { error: string }).error, /feature-specific visible assertion/);
  assert.deepEqual(await cockpit.store.journeys(), []);
  const saved = await post(`/api/targets/${uat.id}/journeys`, journey);
  assert.equal(saved.status, 201);
  const { id, targetId } = await saved.json() as { id: string; targetId: string };
  assert.equal(targetId, uat.id);
  const revision = { ...journey, id, steps: [{ action: "text", selector: "#feature", text: "Ready" }] };
  assert.equal((await post(`/api/targets/${uat.id}/journeys`, revision)).status, 201);
  const prodProfile = await post(`/api/targets/${prod.id}/profiles`, { name: "Anonymous", anonymous: true });
  const prodId = (await prodProfile.json() as { id: string }).id;
  const denied = await post(`/api/targets/${prod.id}/journeys`, { ...journey, profileId: prodId, steps: [
    { action: "click", selector: "#edit" }, ...journey.steps,
  ] });
  assert.equal(denied.status, 422);
  assert.match((await denied.json() as { error: string }).error, /Production journeys/);
  assert.deepEqual((await cockpit.store.journeys()).map(row => ({ id: row.id, steps: row.steps })), [{ id, steps: revision.steps }]);
});

test("synthetic mission routes support review, snippets, approval and evidence", async t => {
  const { cockpit, get, post } = await fixture(t);
  assert.equal((await post("/api/missions", {})).status, 422);
  assert.equal((await post("/api/missions", { synthetic: true, targetId: randomUUID() })).status, 422);
  assert.equal((await post("/api/missions", { targetId: randomUUID() })).status, 404);
  assert.equal((await get(`/api/missions/${randomUUID()}`)).status, 404);
  const response = await post("/api/missions", { synthetic: true, blockedExample: true });
  assert.equal(response.status, 202);
  const { id } = await response.json() as { id: string };
  const blocked = await cockpit.engine.wait(id);
  assert.equal(blocked.status, "BLOCKED");
  assert.equal((await fetch(cockpit.origin + `/api/missions/${id}/report`)).status, 401);
  const report = await get(`/api/missions/${id}/report`);
  assert.equal(report.status, 200);
  assert.match(report.headers.get("content-disposition")!, /^attachment;/);
  assert.equal(report.headers.get("cache-control"), "no-store");
  assert.match(report.headers.get("content-security-policy")!, /sandbox/);
  assert.match(await report.text(), /BLOCKED/);
  assert.ok(blocked.scan);
  const entry = blocked.scan.files[0]!;
  const snippet = await get(`/api/missions/${id}/snippet?file=${encodeURIComponent(entry.path)}&line=1`);
  assert.equal(snippet.status, 200);
  assert.equal((await snippet.json() as { hash: string }).hash, entry.sha256);
  assert.equal((await get(`/api/missions/${id}/snippet?file=unknown&line=1`)).status, 404);
  assert.equal((await get(`/api/missions/${id}/snippet?file=unknown&line=0`)).status, 422);
  const call = blocked.scan.calls.find(item => item.status === "UNRESOLVED");
  assert.ok(call);
  const resolution = { callId: call.id, sourceHash: call.sourceHash, method: "GET", url: "/_api/fixture_orders?$select=fixture_name",
    entitySet: "fixture_orders", columns: { fixture_order: ["fixture_name"] },
    note: "Reviewed the synthetic fixture request.", confirmed: true };
  const resolved = await post(`/api/missions/${id}/resolve`, resolution);
  assert.equal(resolved.status, 200);
  const ready = await resolved.json() as { status: string; plan: { hash: string } };
  assert.equal(ready.status, "READY");
  assert.equal((await post(`/api/missions/${id}/approve`, { planHash: "0".repeat(64), confirmed: true })).status, 409);
  assert.equal((await post(`/api/missions/${id}/approve`, { planHash: ready.plan.hash, confirmed: true })).status, 202);
  assert.equal((await cockpit.engine.wait(id)).status, "VERIFIED");
  assert.equal((await get(`/api/missions/${id}`)).status, 200);
  const evidence = await get(`/api/missions/${id}/evidence`);
  assert.equal(evidence.status, 200);
  assert.equal((await evidence.json() as { format: string }).format, "power-pages-cockpit/v1");
  assert.equal((await post(`/api/missions/${id}/verify`, {})).status, 202);
  await cockpit.engine.wait(id);
  assert.equal((await post(`/api/missions/${id}/cancel`, { confirmed: true })).status, 409);
  let cancelled: string | undefined;
  t.mock.method(cockpit.engine, "cancel", (missionId: string) => { cancelled = missionId; });
  assert.equal((await post(`/api/missions/${id}/cancel`, { confirmed: false })).status, 422);
  assert.equal(cancelled, undefined);
  assert.equal((await post(`/api/missions/${id}/cancel`, { confirmed: true })).status, 202);
  assert.equal(cancelled, id);
  assert.equal((await post(`/api/missions/${id}/external-verify`, { planHash: ready.plan.hash, confirmed: true,
    note: "Synthetic external confirmation" })).status, 409);
});

test("static assets are scoped, typed and served with an inline-script CSP", async t => {
  const directory = await mkdtemp(resolve(".server-assets-"));
  const previous = process.env.AZURE_CONFIG_DIR;
  const ui = join(directory, "dist", "ui");
  await mkdir(join(ui, "folder"), { recursive: true });
  const script = "console.log('fixture');";
  await writeFile(join(ui, "index.html"), `<script>${script}</script>`);
  for (const [file, content] of [
    ["app.js", "let x=1;"], ["style.css", "body{}"], ["image.svg", "<svg/>"], ["favicon.svg", "<svg/>"], ["data.bin", "data"],
  ]) {
    await writeFile(join(ui, file!), content!);
  }
  const cockpit = await startCockpit({ root: directory, port: 0, dataDirectory: join(directory, "data"), toolCapabilities: [] });
  t.after(async () => {
    try { await cockpit.close(); } finally {
      if (previous === undefined) delete process.env.AZURE_CONFIG_DIR; else process.env.AZURE_CONFIG_DIR = previous;
      await rm(directory, { recursive: true, force: true });
    }
  });
  const page = await fetch(cockpit.origin);
  const hash = createHash("sha256").update(script).digest("base64");
  assert.match(page.headers.get("content-security-policy")!, new RegExp(`sha256-${hash.replace(/[+]/g, "\\+")}`));
  assert.equal(page.headers.get("cache-control"), "no-store");
  await writeFile(join(ui, "plain.html"), "<h1>Fixture</h1>");
  const plain = await fetch(`${cockpit.origin}/plain.html`);
  assert.equal(plain.status, 200);
  assert.doesNotMatch(plain.headers.get("content-security-policy")!, /sha256-/);
  for (const [path, type] of [
    ["app.js", "text/javascript"], ["style.css", "text/css"], ["image.svg", "image/svg+xml"],
    ["favicon.svg", "image/svg+xml"], ["data.bin", "application/octet-stream"],
  ]) {
    const asset = await fetch(`${cockpit.origin}/${path}`);
    assert.equal(asset.status, 200);
    assert.ok(asset.headers.get("content-type")?.startsWith(type!));
    assert.equal(asset.headers.get("cache-control"), "private, max-age=3600");
    assert.ok((await asset.text()).length);
  }
  assert.equal((await fetch(cockpit.origin + "/folder")).status, 404);
  const missing = await fetch(cockpit.origin + "/missing.js");
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Asset not found." });
  const malformed = await fetch(cockpit.origin + "/bad%ZZ");
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: "Invalid asset path encoding." });
  assert.equal((await fetch(cockpit.origin + "/..%2foutside")).status, 403);
});

test("private launch records reject invalid, unauthenticated and mismatched instances", async t => {
  const { cockpit, directory } = await fixture(t);
  const filename = join(directory, "server.lock");
  const original = await readFile(filename, "utf8");
  const record = JSON.parse(original) as { pid: number; nonce: string; origin: string; accessKey: string };
  try {
    assert.equal((await runningCockpit(directory))?.origin, cockpit.origin);
    await assert.rejects(startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] }), /recorded PID is running/);
    await writeFile(filename, "{");
    await assert.rejects(runningCockpit(directory), /damaged/);
    await writeFile(filename, JSON.stringify({ pid: process.pid }));
    await assert.rejects(runningCockpit(directory), /invalid/);
    await writeFile(filename, JSON.stringify({ ...record, origin: "https://example.invalid" }));
    await assert.rejects(runningCockpit(directory), /no valid private launch record/);
    await writeFile(filename, JSON.stringify({ ...record, accessKey: "0".repeat(64) }));
    await assert.rejects(runningCockpit(directory), /could not authenticate/);
    await writeFile(filename, JSON.stringify({ ...record, nonce: randomUUID() }));
    await assert.rejects(runningCockpit(directory), /identity does not match/);
    const impostor = createServer((_request, response) => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ nonce: "invalid" }));
    });
    await new Promise<void>(resolveListen => impostor.listen(0, "127.0.0.1", resolveListen));
    try {
      const address = impostor.address();
      assert.ok(address && typeof address !== "string");
      await writeFile(filename, JSON.stringify({ ...record, origin: `http://127.0.0.1:${address.port}` }));
      await assert.rejects(runningCockpit(directory), /identity does not match/);
    } finally { await new Promise<void>((resolveClose, reject) => impostor.close(error => error ? reject(error) : resolveClose())); }
  } finally { await writeFile(filename, original); }
});

test("administrative intake and assessments preserve their unverified and historical status", async t => {
  const { get, post } = await fixture(t);
  const manifest = {
    contractVersion: 1, orgUrl: "https://fixture.crm.dynamics.com", environment: "uat", source: "pac",
    capturedAt: "2026-12-12T00:00:00.000Z", evidenceReference: "Synthetic administrative fixture only", sites: [],
  };
  assert.equal((await post("/api/environment-assessments", { administrativeInventoryId: randomUUID() })).status, 404);
  const intake = await post("/api/administrative-inventories", manifest);
  assert.equal(intake.status, 201);
  const record = await intake.json() as { id: string; independentVerification: string };
  assert.equal(record.independentVerification, "UNVERIFIED");
  const list = await (await get("/api/administrative-inventories")).json() as { records: unknown[]; notice: string };
  assert.equal(list.records.length, 1);
  assert.match(list.notice, /not independently authenticated/);
  const created = await post("/api/environment-assessments", { administrativeInventoryId: record.id });
  assert.equal(created.status, 201);
  const assessments = await (await get("/api/environment-assessments")).json() as { records: { historicalSnapshot: boolean }[]; notice: string };
  assert.equal(assessments.records[0]?.historicalSnapshot, true);
  assert.match(assessments.notice, /do not establish/);
});

test("handoff and external routes reject unqualified synthetic missions after validating input", async t => {
  const { cockpit, post } = await fixture(t);
  const created = await post("/api/missions", { synthetic: true });
  const { id } = await created.json() as { id: string };
  const mission = await cockpit.engine.wait(id);
  assert.ok(mission.plan);
  const hash = mission.plan.hash;
  const approvalId = randomUUID();
  const prefix = `/api/missions/${id}/handoff`;
  assert.equal((await post(`${prefix}/draft`, { confirmed: false })).status, 422);
  assert.equal((await post(`${prefix}/draft`, { confirmed: true })).status, 409);
  const approval = {
    target: { id: mission.target.id, orgUrl: mission.target.orgUrl, siteUrl: mission.target.siteUrl,
      siteId: mission.target.siteId, environment: mission.target.environment, dataModel: "standard" },
    planHash: hash, artifactDigest: "a".repeat(64), confirmed: true, reviewer: "Fixture reviewer",
    note: "Synthetic review fixture only", expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  assert.equal((await post(`${prefix}/approve`, approval)).status, 409);
  assert.equal((await post(`${prefix}/revoke`, { approvalId, confirmed: true })).status, 409);
  assert.equal((await post(`${prefix}/prepare`, { approvalId, confirmed: true })).status, 409);
  assert.equal((await post(`${prefix}/declare`, { declarationId: randomUUID(), artifactDigest: approval.artifactDigest,
    planHash: hash, declaredStatus: "UNKNOWN", confirmed: true, note: "Synthetic declaration only" })).status, 409);
  assert.equal((await post(`/api/missions/${id}/external-verify`, { planHash: hash,
    confirmed: true, note: "Synthetic declaration only" })).status, 409);

  const calls: string[] = [];
  t.mock.method(cockpit.engine, "draftHandoff", async (missionId: string) => {
    assert.equal(missionId, id); calls.push("draft"); return mission;
  });
  t.mock.method(cockpit.engine, "approveHandoff", async (missionId: string, input: Parameters<typeof cockpit.engine.approveHandoff>[1]) => {
    assert.equal(missionId, id); assert.equal(input.artifactDigest, approval.artifactDigest);
    calls.push("approve"); return mission;
  });
  t.mock.method(cockpit.engine, "prepareHandoff", async (missionId: string, supplied: string) => {
    assert.equal(missionId, id); assert.equal(supplied, approvalId); calls.push("prepare"); return mission;
  });
  t.mock.method(cockpit.engine, "revokeHandoff", async (missionId: string, supplied: string) => {
    assert.equal(missionId, id); assert.equal(supplied, approvalId); calls.push("revoke"); return mission;
  });
  t.mock.method(cockpit.engine, "declareExternal", async (missionId: string, input: Parameters<typeof cockpit.engine.declareExternal>[1]) => {
    assert.equal(missionId, id); assert.equal(input.declaredStatus, "UNKNOWN"); calls.push("declare"); return mission;
  });
  assert.equal((await post(`${prefix}/draft`, { confirmed: true })).status, 200);
  assert.equal((await post(`${prefix}/approve`, approval)).status, 200);
  assert.equal((await post(`${prefix}/prepare`, { approvalId, confirmed: true })).status, 200);
  assert.equal((await post(`${prefix}/revoke`, { approvalId, confirmed: true })).status, 200);
  assert.equal((await post(`${prefix}/declare`, { declarationId: randomUUID(), artifactDigest: approval.artifactDigest,
    planHash: hash, declaredStatus: "UNKNOWN", confirmed: true, note: "Synthetic declaration only" })).status, 200);
  assert.deepEqual(calls, ["draft", "approve", "prepare", "revoke", "declare"]);
});

test("damaged mission history blocks assessment creation while preserving the original record", async t => {
  const { cockpit, directory, get, post } = await fixture(t);
  const file = join(directory, "missions", `${randomUUID()}.json`);
  await writeFile(file, "{damaged history");
  const intake = await post("/api/administrative-inventories", {
    contractVersion: 1, orgUrl: "https://fixture.crm.dynamics.com", environment: "uat", source: "pac",
    capturedAt: "2026-12-12T00:00:00.000Z", evidenceReference: "Synthetic inventory only", sites: [],
  });
  assert.equal(intake.status, 201);
  const { id } = await intake.json() as { id: string };
  const denied = await post("/api/environment-assessments", { administrativeInventoryId: id });
  assert.equal(denied.status, 409);
  assert.match((await denied.json() as { error: string }).error, /history is incomplete/i);
  const result = await (await get("/api/environment-assessments")).json() as { historyDiagnostics: unknown[]; notice: string };
  assert.equal(result.historyDiagnostics.length, 1);
  assert.match(result.notice, /incomplete/i);
  assert.equal(await readFile(file, "utf8"), "{damaged history");
  assert.equal((await cockpit.store.environmentAssessments()).length, 0);
});

test("live source snippets refuse changed files", async t => {
  const { cockpit, directory, get, post } = await fixture(t);
  const response = await post("/api/missions", { synthetic: true });
  const { id } = await response.json() as { id: string };
  const mission = await cockpit.engine.wait(id);
  assert.ok(mission.scan);
  const entry = mission.scan.files[0]!;
  const original = await get(`/api/missions/${id}/snippet?file=${encodeURIComponent(entry.path)}&line=1`);
  const text = (await original.json() as { text: string }).text;
  await writeFile(join(directory, entry.path), text);
  mission.mode = "live";
  mission.scan.sourceRoot = directory;
  await cockpit.store.saveMission(mission);
  const result = await get(`/api/missions/${id}/snippet?file=${encodeURIComponent(entry.path)}&line=1`);
  assert.equal(result.status, 200);
  await writeFile(join(directory, entry.path), text + "\n// changed");
  const changed = await get(`/api/missions/${id}/snippet?file=${encodeURIComponent(entry.path)}&line=1`);
  assert.equal(changed.status, 409);
  assert.match((await changed.json() as { error: string }).error, /source file changed/i);
  mission.scan.files[0]!.path = "../outside.js";
  await cockpit.store.saveMission(mission);
  const traversal = await get(`/api/missions/${id}/snippet?file=${encodeURIComponent("../outside.js")}&line=1`);
  assert.equal(traversal.status, 403);
});

test("history pagination and development origins are explicit opt-ins", async t => {
  const { cockpit, get, post } = await fixture(t);
  const created = await post("/api/missions", { synthetic: true });
  const id = (await created.json() as { id: string }).id;
  const mission = await cockpit.engine.wait(id);
  for (let index = 0; index < 50; index++) {
    await cockpit.store.saveMission({ ...mission, id: randomUUID() });
  }
  const recent = await (await get("/api/state")).json() as { missions: unknown[] };
  const all = await (await get("/api/state?history=all")).json() as { missions: unknown[] };
  assert.equal(recent.missions.length, 50);
  assert.equal(all.missions.length, 51);
  const previous = process.env.COCKPIT_DEV;
  try {
    process.env.COCKPIT_DEV = "0";
    assert.equal((await get("/api/state", { Origin: "http://localhost:5173" })).status, 403);
    process.env.COCKPIT_DEV = "1";
    assert.equal((await get("/api/state", { Origin: "http://localhost:5173" })).status, 200);
    assert.equal((await get("/api/state", { Origin: "http://127.0.0.1:5173" })).status, 200);
    assert.equal((await get("/api/state", { Origin: "http://attacker.invalid:5173" })).status, 403);
  } finally {
    if (previous === undefined) delete process.env.COCKPIT_DEV; else process.env.COCKPIT_DEV = previous;
  }
});

test("watch skips pending work and recent scans, then schedules a due target", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { cockpit, post } = await fixture(t);
  const response = await post("/api/targets", { ...targetInput(), monitorMinutes: 15 });
  const { id } = await response.json() as { id: string };
  const sampleResponse = await post("/api/missions", { synthetic: true });
  const sampleId = (await sampleResponse.json() as { id: string }).id;
  const sample = await cockpit.engine.wait(sampleId);
  const target = (await cockpit.store.targets())[0]!;
  let missions: Mission[] = [];
  t.mock.method(cockpit.store, "targets", async () => [target]);
  t.mock.method(cockpit.store, "missions", async () => missions);
  let observed!: (id: string) => void;
  const scheduled = new Promise<string>(resolveScheduled => { observed = resolveScheduled; });
  let calls = 0;
  t.mock.method(cockpit.engine, "create", async (target?: Target) => {
    assert.ok(target);
    calls++;
    observed(target.id);
    return sample;
  });
  const tick = async () => { t.mock.timers.tick(60000); await new Promise<void>(resolveTurn => setImmediate(resolveTurn)); };
  target.monitorMinutes = 0;
  await tick();
  assert.equal(calls, 0);
  target.monitorMinutes = 15;
  missions = [{ ...sample, mode: "live", target, status: "BLOCKED", createdAt: "2000-01-01T00:00:00.000Z" }];
  await tick();
  assert.equal(calls, 0);
  missions = [{ ...sample, mode: "live", target, status: "VERIFIED", createdAt: new Date().toISOString() }];
  await tick();
  assert.equal(calls, 0);
  missions = [{ ...sample, mode: "live", target, status: "READY", createdAt: "2000-01-01T00:00:00.000Z" }];
  await tick();
  assert.equal(calls, 0);
  missions = [{ ...sample, mode: "live", target, status: "VERIFIED", createdAt: "2000-01-01T00:00:00.000Z" }];
  t.mock.timers.tick(60000);
  assert.equal(await scheduled, id);
  assert.equal(calls, 1);
});

test("startup rejects invalid keys and busy ports without leaving a lock", async t => {
  const directory = await mkdtemp(resolve(".server-startup-"));
  const otherDirectory = join(directory, "other");
  const previous = process.env.AZURE_CONFIG_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.AZURE_CONFIG_DIR; else process.env.AZURE_CONFIG_DIR = previous;
    await rm(directory, { recursive: true, force: true });
  });
  assert.equal(await runningCockpit(directory), undefined);
  await assert.rejects(startCockpit({ root: resolve("."), port: 0, dataDirectory: directory,
    accessKey: "too short", toolCapabilities: [] }), /at least 24/);
  assert.equal(await runningCockpit(directory), undefined);
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  try {
    await assert.rejects(startCockpit({ root: resolve("."), port: Number(new URL(cockpit.origin).port),
      dataDirectory: otherDirectory, toolCapabilities: [] }), /EADDRINUSE/);
    assert.equal(await runningCockpit(otherDirectory), undefined);
  } finally { await cockpit.close(); }
  assert.equal(await runningCockpit(directory), undefined);
  const child = await promisify(execFile)(process.execPath, ["-e", "process.stdout.write(String(process.pid))"]);
  await writeFile(join(directory, "server.lock"), JSON.stringify({ pid: Number(child.stdout), nonce: randomUUID() }));
  assert.equal(await runningCockpit(directory), undefined);
  const reopened = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  await reopened.close();
  assert.equal(await runningCockpit(directory), undefined);
});
