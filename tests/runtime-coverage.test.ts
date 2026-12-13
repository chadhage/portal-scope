import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { chromium } from "@playwright/test";
import { Runtime, assertPublicSite, columnDenialStatus } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { MissionCancelled, targetInputSchema } from "../cockpit/types.ts";
import type { Journey, RoleProfile, Target } from "../cockpit/types.ts";
import { call, inventory, scan } from "../fixtures/factory.ts";

async function setup(t: import("node:test").TestContext) {
  const directory = await mkdtemp(resolve(".runtime-unit-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new Store(directory);
  await store.initialize();
  return store;
}

function target(siteUrl = "https://portal.example.invalid"): Target {
  return { ...targetInputSchema.parse({ name: "Fixture", environment: "uat",
    orgUrl: "https://example.crm.dynamics.com", siteUrl, siteId: randomUUID() }),
    id: randomUUID(), createdAt: new Date().toISOString() };
}

test("public-site guard and explicit column-denial evidence", async () => {
  await assert.rejects(assertPublicSite("http://localhost"), /HTTPS/);
  await assert.rejects(assertPublicSite("https://127.0.0.1"), /nonpublic/);
  for (const [status, message, expected] of [
    [200, "", "FAIL"], [403, "Column secret access denied", "PASS"],
    [400, "Attribute is not enabled for Web API", "PASS"],
    [403, "Column secret access denied: session expired", "UNVERIFIED"],
    [500, "Column secret access denied", "UNVERIFIED"],
    [403, "Access denied", "UNVERIFIED"],
    [403, "Column other not allowed", "UNVERIFIED"],
  ] as const) assert.equal(columnDenialStatus(status, message, "secret"), expected);
});

test("state imports retain only target cookies and origins; anonymous captures persist", async t => {
  const store = await setup(t), runtime = new Runtime(store), site = target("https://portal.example.invalid");
  const cookie = (domain: string) => ({ name: domain, value: "private", domain, path: "/", expires: -1,
    httpOnly: true, secure: true, sameSite: "Lax" });
  const state = { cookies: [cookie(".example.invalid"), cookie("other.invalid")], origins: [
    { origin: site.siteUrl, localStorage: [{ name: "key", value: "value" }] },
    { origin: "https://other.invalid", localStorage: [] },
  ] };
  const profile = await runtime.importState(site, "Signed in", ["role"], state);
  assert.equal(profile.status, "READY");
  const saved = JSON.parse(await readFile(store.sessionPath(profile.id), "utf8"));
  assert.deepEqual(saved.cookies.map((row: { domain: string }) => row.domain), [".example.invalid"]);
  assert.deepEqual(saved.origins.map((row: { origin: string }) => row.origin), [site.siteUrl]);
  await assert.rejects(runtime.importState(site, "wrong", [], { cookies: [cookie("other.invalid")], origins: [] }), /No session state/);
  await assert.rejects(runtime.importState(site, "invalid", [], { cookies: [], origins: [{ origin: "bad" }] }));
  const anonymous = await runtime.capture(site, "Anonymous", [], true);
  assert.equal(anonymous.status, "ANONYMOUS");
  assert.ok((await store.profiles()).some(row => row.id === anonymous.id));
  await assert.rejects(runtime.finish(anonymous.id), /no longer active/);
  await runtime.close();
});

test("role inheritance fails closed and missing browser is reported without network access", async t => {
  const store = await setup(t);
  class NoBrowser extends Runtime {
    override async capability() { return { name: "Browser verification", available: false, detail: "fixture" }; }
  }
  const runtime = new NoBrowser(store), site = target(), inv = inventory(), fixture = scan();
  let checks = await runtime.verify(site, inv, fixture, [], []);
  assert.deepEqual(checks.map(row => row.name), ["Role coverage", "Browser setup"]);
  inv.permissions[0]!.attributes.parententitypermission = "missing";
  await assert.rejects(runtime.verify(site, inv, fixture, [], []), /parent table permission is missing/);
  inv.permissions[0]!.attributes.parententitypermission = inv.permissions[0]!.id;
  await assert.rejects(runtime.verify(site, inv, fixture, [], []), /Cyclic/);
  const parent = { ...inv.permissions[0]!, id: "parent", roleIds: ["parent-role"], attributes: {} };
  inv.permissions[0]!.attributes.parententitypermission = parent.id;
  inv.permissions.push(parent);
  checks = await runtime.verify(site, inv, fixture, [], []);
  assert.ok(checks.some(row => row.name === "Role coverage" && row.profile === "parent-role"));
});

test("the actual capability check reports a missing browser without installing anything", async () => {
  const moduleUrl = new URL("../cockpit/runtime.ts", import.meta.url).href;
  const script = `import { Runtime } from ${JSON.stringify(moduleUrl)};
    console.log(JSON.stringify(await new Runtime({}).capability()));`;
  const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "-e", script], {
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: resolve(`.runtime-absent-${randomUUID()}`) },
  });
  const capability = JSON.parse(stdout);
  assert.equal(capability.available, false);
  assert.match(capability.detail, /browsers:install/);
});

test("headed sign-in captures save, cancel and clean up real local sessions", async t => {
  const store = await setup(t);
  const runtime = new Runtime(store);
  if (!(await runtime.capability()).available) {
    t.skip("Chromium is not installed; install Playwright browsers to run sign-in capture");
    return;
  }
  if (process.platform !== "win32" && process.platform !== "darwin" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    t.skip("A graphical display is required for headed sign-in capture");
    return;
  }
  try {
    const browser = await chromium.launch({ headless: false });
    await browser.close();
  } catch (error) {
    if (error instanceof Error && /Executable doesn't exist at|Missing X server or \$DISPLAY|without having a XServer/i.test(error.message)) {
      t.skip("Headed Chromium or its graphical display is unavailable");
      return;
    }
    throw error;
  }
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" }).end(
      "<script>localStorage.setItem('synthetic','session'); document.cookie='fixture=only';</script>");
  });
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  class LocalRuntime extends Runtime {
    protected override async checkSite(url: string) { assert.equal(url, origin); }
  }
  const local = new LocalRuntime(store);
  t.after(() => local.close());
  const site = target();
  site.siteUrl = origin;
  const capture = await local.capture(site, "Sign in", ["declared-role"], false);
  assert.equal(capture.status, "CAPTURING");
  const finished = await local.finish(capture.id);
  assert.equal(finished.status, "READY");
  assert.ok(finished.capturedAt);
  const state = JSON.parse(await readFile(store.sessionPath(capture.id), "utf8"));
  assert.equal(state.origins[0].localStorage[0].value, "session");
  assert.ok(state.cookies.some((cookie: { name: string }) => cookie.name === "fixture"));
  await assert.rejects(local.finish(capture.id), /no longer active/);
  const cancelled = await local.capture(site, "Cancel", [], false);
  assert.equal((await local.finish(cancelled.id, true)).status, "CANCELLED");
  await assert.rejects(readFile(store.sessionPath(cancelled.id)), { code: "ENOENT" });
  const open = await local.capture(site, "Close", [], false);
  await local.close();
  await assert.rejects(local.finish(open.id), /no longer active/);
  const before = (await store.profiles()).length;
  class FailingContextRuntime extends LocalRuntime {
    protected override async context(): Promise<never> { throw new Error("Synthetic context failure"); }
  }
  const failing = new FailingContextRuntime(store);
  t.after(() => failing.close());
  await assert.rejects(failing.capture(site, "Failed", [], false), /Synthetic context failure/);
  assert.equal((await store.profiles()).length, before);
});

test("real Chromium verifies synthetic local journeys, API projections and write guards", async t => {
  const store = await setup(t);
  if (!(await new Runtime(store).capability()).available) {
    t.skip("Chromium is not installed; install Playwright browsers to run this integration test");
    return;
  }
  try {
    const browser = await chromium.launch({ headless: true });
    await browser.close();
  } catch (error) {
    if (error instanceof Error && /Executable doesn't exist at/.test(error.message)) {
      t.skip("Playwright's Chromium headless executable is not installed");
      return;
    }
    throw error;
  }
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url!, "http://127.0.0.1");
    requests.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/write") { res.writeHead(204).end(); return; }
    if (url.pathname === "/without-token") {
      res.writeHead(200, { "content-type": "text/html" }).end("<h1 id='heading'>No token helper</h1>");
      return;
    }
    if (!url.pathname.startsWith("/_api/")) {
      res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html>
        <h1 id="heading">Fixture ready</h1><span id="guard">Waiting</span><input id="input"><button id="submit"
        onclick="fetch('/write',{method:'POST'}).then(()=>document.querySelector('#heading').textContent='Saved').catch(()=>document.querySelector('#heading').textContent='Blocked')">Save</button>
        <script>window.shell={getTokenDeferred(){return {done(fn){fn('fixture-token');return this},fail(){return this}}}};
        fetch('/startup-write',{method:'POST'}).then(()=>document.querySelector('#guard').textContent='Allowed')
          .catch(()=>document.querySelector('#guard').textContent='Blocked');</script>`);
      return;
    }
    res.setHeader("content-type", "application/json");
    if (url.searchParams.get("$select") === "fixture_private") {
      res.writeHead(403).end(JSON.stringify({ error: { message: "Column fixture_private access denied" } })); return;
    }
    const mode = url.searchParams.get("mode");
    if (mode === "denied") { res.writeHead(403).end(JSON.stringify({ error: { message: "denied" } })); return; }
    if (mode === "bad") { res.end(JSON.stringify({ unexpected: true })); return; }
    const values = mode === "empty" ? [] : mode === "missing" ? [{ fixture_owner: { fixture_label: "x" } }] :
      mode === "wrongpath" ? [{ fixture_name: "x", fixture_owner: {} }] :
      mode === "null" ? [{ fixture_name: "x", fixture_owner: null }] :
      [{ fixture_name: "x", fixture_owner: { fixture_label: "x" } }];
    res.end(JSON.stringify({ value: values }));
  });
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  t.after(() => new Promise<void>((resolveClose, reject) => server.close(error => error ? reject(error) : resolveClose())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  class LocalRuntime extends Runtime {
    protected override async checkSite(url: string) { assert.equal(url, origin); }
  }
  const runtime = new LocalRuntime(store);
  t.after(() => runtime.close());
  const site = target();
  site.siteUrl = origin;
  const inv = inventory();
  inv.roles[0]!.attributes.anonymoususersrole = true;
  inv.permissions[0]!.attributes.create = true;
  const profile: RoleProfile = { id: randomUUID(), targetId: site.id, name: "Anonymous", roleIds: [], anonymous: true, status: "ANONYMOUS" };
  const journey = (name: string, steps: Journey["steps"], isolatedNonproductionData = false): Journey =>
    ({ id: randomUUID(), targetId: site.id, profileId: profile.id, name, steps, isolatedNonproductionData });
  const journeys = [
    journey("Read", [{ action: "goto", path: "/" }, { action: "visible", selector: "#heading" },
      { action: "text", selector: "#heading", text: "Fixture ready" },
      { action: "text", selector: "#guard", text: "Blocked" }]),
    journey("Write", [{ action: "fill", selector: "#input", value: "synthetic" },
      { action: "click", selector: "#submit" }, { action: "text", selector: "#heading", text: "Saved" }], true),
    journey("Unsafe", [{ action: "click", selector: "#submit" }, { action: "visible", selector: "#heading" }]),
    journey("No assertion", [{ action: "goto", path: "/" }]),
    journey("Offsite", [{ action: "goto", path: "https://elsewhere.invalid/" }, { action: "visible", selector: "#heading" }]),
  ];
  const calls = ["good", "empty", "missing", "wrongpath", "null", "bad", "denied"].map(mode =>
    ({ ...call(), id: mode, url: `/_api/fixture_orders?mode=${mode}` }));
  calls.push({ ...call(), id: "post", method: "POST", url: "/_api/fixture_orders" });
  const checks = await runtime.verify(site, inv, scan(calls), [profile], journeys, false, () => {}, true);
  const find = (fragment: string) => checks.find(row => row.name.includes(fragment));
  for (const [name, status] of [["Read", "PASS"], ["Write", "PASS"], ["Unsafe", "FAIL"],
    ["No assertion", "FAIL"], ["Offsite", "FAIL"], ["call:" + profile.id + ":good", "PASS"],
    ["call:" + profile.id + ":empty", "UNVERIFIED"], ["call:" + profile.id + ":missing", "FAIL"],
    ["call:" + profile.id + ":wrongpath", "FAIL"], ["call:" + profile.id + ":null", "UNVERIFIED"],
    ["call:" + profile.id + ":bad", "FAIL"], ["call:" + profile.id + ":denied", "FAIL"],
    ["mutation:", "UNVERIFIED"], ["excluded:", "PASS"]] as const) {
    assert.equal(find(name)?.status, status, `${name}: ${JSON.stringify(find(name))}`);
  }
  assert.equal(requests.filter(row => row === "POST /write").length, 1);
  assert.equal(requests.filter(row => row === "POST /startup-write").length, 0);
  const readOnly = await runtime.verify(site, inv, scan([calls.at(-1)!]), [profile], journeys, true);
  assert.equal(readOnly.find(row => row.name.startsWith("Write"))?.status, "SKIPPED");
  assert.equal(readOnly.find(row => row.name.includes("mutation:"))?.status, "SKIPPED");
  const noApproval = await runtime.verify(site, inv, scan([]), [profile], [journeys[1]!], false);
  assert.equal(noApproval.find(row => row.name.startsWith("Write"))?.status, "SKIPPED");
  assert.equal(requests.filter(row => row === "POST /write").length, 1);
  const prod = await runtime.verify({ ...site, environment: "prod" }, inv, scan([calls.at(-1)!]),
    [profile], [journeys[1]!], false, () => {}, true);
  assert.equal(prod.find(row => row.name.startsWith("Write"))?.status, "SKIPPED");
  assert.equal(prod.find(row => row.name.includes("mutation:"))?.status, "SKIPPED");
  assert.equal(requests.filter(row => row === "POST /write").length, 1);

  const noAccess = structuredClone(inv);
  noAccess.permissions[0]!.roleIds = ["different-role"];
  const denied = await runtime.verify(site, noAccess, scan([calls[0]!, calls[6]!, calls.at(-1)!]), [profile], [], false);
  assert.equal(denied.find(row => row.name.includes(":good]"))?.status, "FAIL");
  assert.equal(denied.find(row => row.name.includes(":denied]"))?.status, "UNVERIFIED");
  assert.equal(denied.find(row => row.name.includes("mutation:"))?.status, "SKIPPED");
  assert.ok(denied.some(row => row.name === "Application journeys" && row.status === "UNVERIFIED"));
  const badOrigin = { ...call(), url: "http://elsewhere.invalid/_api/fixture_orders" };
  const invalid = await runtime.verify(site, inv, scan([badOrigin]), [profile], []);
  assert.match(invalid.find(row => row.name === "Profile verification")?.message ?? "", /origin is invalid/);
  const missingState: RoleProfile = { ...profile, id: randomUUID(), anonymous: false, status: "READY", name: "Missing session" };
  const missing = await runtime.verify(site, inv, scan([]), [missingState, profile], []);
  assert.equal(missing.find(row => row.name === "Profile verification" && row.profile === "Missing session")?.status, "FAIL");
  const apiCount = requests.filter(row => row.startsWith("GET /_api/")).length;
  const tokenless = journey("Tokenless", [{ action: "goto", path: "/without-token" },
    { action: "visible", selector: "#heading" }]);
  const withoutToken = await runtime.verify(site, inv, scan([calls[0]!]), [profile], [tokenless]);
  assert.match(withoutToken.find(row => row.name === "Profile verification")?.message ?? "", /CSRF-token helper is unavailable/);
  assert.equal(requests.filter(row => row.startsWith("GET /_api/")).length, apiCount);
  await assert.rejects(runtime.verify(site, inv, scan([]), [profile], [], false, () => { throw new MissionCancelled(); }), MissionCancelled);
  let stops = 0;
  await assert.rejects(runtime.verify(site, inv, scan([]), [profile], [journeys[0]!], false, () => {
    if (++stops === 3) throw new MissionCancelled();
  }), MissionCancelled);
});
