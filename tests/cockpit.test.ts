import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { inventory, sha } from "../fixtures/factory.ts";
import { Engine, evidenceFor, syntheticSource } from "../cockpit/engine.ts";
import { Runtime } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { runningCockpit, startCockpit } from "../cockpit/server.ts";
import { missionSchema, targetInputSchema } from "../cockpit/types.ts";
import type { RuntimeCheck, Target } from "../cockpit/types.ts";
import { writeSetting } from "../cockpit/write.ts";
import { makePlan, reviewCalls } from "../cockpit/plan.ts";
import { downloadSource, readSource } from "../cockpit/source.ts";
import { canonical } from "../core/types.ts";

async function directory(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), "power-pages-cockpit-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("canonical digests distinguish ordered sequences but ignore object key order", () => {
  assert.notEqual(canonical({ steps: ["fill", "submit"] }), canonical({ steps: ["submit", "fill"] }));
  assert.equal(canonical({ b: 2, a: 1 }), canonical({ a: 1, b: 2 }));
});

test("source acquisition fails closed until site type and workflow are established", async () => {
  const target = targetInputSchema.parse({ name: "test", environment: "uat", orgUrl: "https://example.crm.dynamics.com",
    siteUrl: "https://example.powerappsportals.com", siteId: randomUUID(), sourceMode: "download" });
  await assert.rejects(downloadSource({ ...target, id: randomUUID(), createdAt: new Date().toISOString() }, "standard", "unused"),
    /Automatic source download is disabled/);
});

test("source collection reports unsupported components", async t => {
  const root = await directory(t);
  await writeFile(join(root, "page.vue"), "<template></template>");
  const scan = await readSource(root, inventory().tables);
  assert.ok(scan.errors.some(error => error.includes("Unsupported source file") && error.includes("page.vue")));
});

test("synthetic missions require an exact approved plan and preserve their evidence", async t => {
  const store = new Store(await directory(t)); await store.initialize();
  const engine = new Engine(store);
  const created = await engine.create();
  const planned = await engine.wait(created.id);
  assert.equal(planned.status, "READY");
  assert.ok(planned.plan);
  assert.equal(planned.plan.changes.length, 1);
  assert.equal(planned.plan.currentGates.every(gate => gate.passed), false);
  assert.equal(planned.plan.proposedGates.every(gate => gate.passed), true);
  await assert.rejects(engine.approve(planned.id, "0".repeat(64), true), /current reviewed plan/);
  await assert.rejects(engine.approve(planned.id, planned.plan.hash, false), /current reviewed plan/);
  assert.equal((await store.mission(planned.id))?.applied.length, 0);
  await engine.approve(planned.id, planned.plan.hash, true);
  const verified = await engine.wait(planned.id);
  assert.equal(verified.status, "VERIFIED");
  assert.equal(verified.verification?.scope, "synthetic");
  assert.equal(verified.verification?.gates.every(gate => gate.passed), true);
  const filename = join(store.directory, "report.json");
  await writeFile(filename, JSON.stringify(evidenceFor(verified)));
  const result = await promisify(execFile)(process.execPath, ["cli.ts", "verify", filename], { cwd: resolve(".") });
  assert.match(result.stdout, /"integrity": "verified"/);
  const altered = evidenceFor(verified);
  altered.mission = { ...verified, target: { ...verified.target, name: "Altered evidence" } };
  await writeFile(filename, JSON.stringify(altered));
  await assert.rejects(promisify(execFile)(process.execPath, ["cli.ts", "verify", filename], { cwd: resolve(".") }), /integrity check failed/);
  const reloaded = await new Store(store.directory).mission(planned.id);
  assert.equal(reloaded?.status, "VERIFIED");
  const legacyLive = missionSchema.parse({ ...verified, mode: "live" });
  assert.equal(legacyLive.status, "CONFIG_VERIFIED");
  assert.equal(legacyLive.verification?.complete, false);
  assert.equal(legacyLive.verification?.runtime.at(-1)?.status, "UNVERIFIED");
});

test("unsupported calls block application until a review matches the source hash", async t => {
  const store = new Store(await directory(t)); await store.initialize();
  const engine = new Engine(store);
  const created = await engine.create(undefined, true);
  const blocked = await engine.wait(created.id);
  assert.equal(blocked.status, "BLOCKED");
  assert.ok(blocked.plan);
  await assert.rejects(engine.approve(blocked.id, blocked.plan.hash, true), /not ready/);
  const call = blocked.scan?.calls.find(row => row.status === "UNRESOLVED");
  assert.ok(call);
  const review = { callId: call.id, sourceHash: "0".repeat(64), method: "GET" as const,
    url: "/_api/fixture_orders?$select=fixture_name", entitySet: "fixture_orders", columns: { fixture_order: ["fixture_name"] },
    note: "Reviewed this synthetic dynamic request against its fixture.", confirmed: true as const };
  await assert.rejects(engine.resolve(blocked.id, review), /stale/);
  const ready = await engine.resolve(blocked.id, { ...review, sourceHash: call.sourceHash });
  assert.equal(ready.status, "READY");
  assert.equal(ready.plan?.exceptions.length, 0);
});

test("source collection extracts YAML callers with original file hashes and retains source-bound exclusions", async t => {
  const root = await directory(t);
  const yaml = `name: Synthetic\nsource: |\n  <script>\n  fetch("/_api/fixture_orders?$select=fixture_name");\n  </script>\n`;
  await writeFile(join(root, "page.yml"), yaml);
  await writeFile(join(root, "calls.js"), 'fetch("/_api/fixture_orders?$select=fixture_name");\nfetch(dynamicAsset);');
  const inv = inventory();
  const scan = await readSource(root, inv.tables);
  assert.equal(scan.errors.length, 0);
  const yamlCall = scan.calls.find(call => call.file === "page.yml");
  assert.ok(yamlCall, "YAML HTML/JS payloads must not disappear.");
  assert.equal(yamlCall.sourceHash, sha(yaml));
  assert.equal(yamlCall.line, 4);
  const ambiguous = scan.calls.find(call => call.apiEvidence === "ambiguous");
  const explicit = scan.calls.find(call => call.apiEvidence === "explicit");
  assert.ok(ambiguous); assert.ok(explicit);
  const target: Target = { ...targetInputSchema.parse({
    name: "Synthetic source", environment: "uat", orgUrl: "https://test.crm.dynamics.com", siteUrl: inv.siteUrl,
    siteId: randomUUID(), sourceMode: "local", sourcePath: root,
  }), id: randomUUID(), createdAt: new Date().toISOString() };
  const decision = { kind: "out-of-scope" as const, callId: ambiguous.id, sourceHash: ambiguous.sourceHash,
    url: "/assets/config.json", note: "Confirmed this fetch loads static application configuration.", confirmed: true as const };
  const reviewed = reviewCalls(scan, [decision], target);
  assert.equal(reviewed.calls.length, scan.calls.length - 1);
  assert.throws(() => reviewCalls(scan, [{ ...decision, callId: explicit.id, sourceHash: explicit.sourceHash }], target), /cannot be excluded/);
  assert.throws(() => reviewCalls(scan, [{ ...decision, url: "/_api/fixture_orders" }], target), /cannot be excluded/);
  assert.equal(makePlan(target, inv, scan, [decision], true).exceptions.length, 0);
});

class ProbeRuntime extends Runtime {
  override async verify(): Promise<RuntimeCheck[]> {
    return [{ name: "Injected test transport", profile: "Synthetic test profile", status: "PASS", message: "Not live tenant evidence." }];
  }
}
async function liveFixture(t: { after(fn: () => Promise<void>): void }, bothWildcard = false) {
  const root = await directory(t);
  const sourcePath = join(root, "site");
  await mkdir(sourcePath);
  await writeFile(join(sourcePath, "site.js"), syntheticSource);
  const target: Target = {
    ...targetInputSchema.parse({
      name: "Transport test", environment: "uat", orgUrl: "https://test.crm.dynamics.com",
      siteUrl: "https://test.powerappsportals.com", siteId: randomUUID(), dataModel: "standard",
      sourceMode: "local", sourcePath, credential: "azure-cli",
    }), id: randomUUID(), createdAt: new Date().toISOString(),
  };
  const fixture = inventory();
  const settings = fixture.settings.map((row, index) => ({
    id: randomUUID(), name: row.name, value: index === 1 || (bothWildcard && index === 3) ? "*" : row.value, etag: 'W/"1"',
  }));
  const roleId = randomUUID();
  const writes: { id: string; value: string; etag: string | null }[] = [];
  let failSecond = false;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = decodeURIComponent(url.pathname).replace("/api/data/v9.2/", "");
    if (init?.method === "PATCH") {
      const id = path.match(/\(([^)]+)\)/)?.[1];
      const row = settings.find(setting => setting.id === id);
      if (!row) return new Response("unknown setting", { status: 404 });
      const payload = z.object({ adx_value: z.string() }).strict().parse(JSON.parse(String(init.body)) as unknown);
      writes.push({ id: row.id, value: payload.adx_value, etag: new Headers(init.headers).get("If-Match") });
      if (failSecond && writes.length === 2) return new Response("synthetic denied update", { status: 503 });
      row.value = payload.adx_value; row.etag = 'W/"2"';
      return new Response(null, { status: 204 });
    }
    const name = /EntityDefinitions\(LogicalName='([^']+)'\)/.exec(path)?.[1];
    if (name && path.includes("/Attributes")) return Response.json({ value: fixture.tables.find(table => table.logicalName === name)!.attributes.map(column => ({
      LogicalName: column, AttributeType: column === "fixture_ownerid" ? "Lookup" : "String",
    })) });
    if (name && path.includes("/ManyToOneRelationships")) return Response.json({ value: name === "fixture_order" ? [{
      ReferencedEntity: "fixture_person", ReferencingAttribute: "fixture_ownerid", ReferencingEntityNavigationPropertyName: "fixture_owner",
    }] : [] });
    if (name && path.includes("/OneToManyRelationships")) return Response.json({ value: [] });
    if (name && path.includes("/ManyToManyRelationships")) return Response.json({ value: [{
      Entity1LogicalName: "adx_entitypermission", Entity2LogicalName: "adx_webrole",
      Entity1NavigationPropertyName: "adx_entitypermission_webrole", Entity2NavigationPropertyName: "adx_webrole_entitypermission",
    }] });
    if (name) {
      const sets: Record<string, string> = { adx_website: "adx_websites", adx_sitesetting: "adx_sitesettings", adx_webrole: "adx_webroles",
        adx_entitypermission: "adx_entitypermissions", fixture_order: "fixture_orders", fixture_person: "fixture_people" };
      const set = sets[name];
      if (!set) return new Response(null, { status: 404 });
      return Response.json({ LogicalName: name, EntitySetName: set, PrimaryIdAttribute: `${name}id` });
    }
    if (path.startsWith("adx_websites(")) return Response.json({ adx_websiteid: target.siteId });
    if (path === "adx_sitesettings") return Response.json({ value: settings.map(row => ({
      adx_sitesettingid: row.id, adx_name: row.name, adx_value: row.value, "@odata.etag": row.etag,
    })) });
    if (path === "adx_webroles") return Response.json({ value: [{ adx_webroleid: roleId, adx_name: "Synthetic reader", adx_authenticatedusersrole: true }] });
    if (path === "adx_entitypermissions") return Response.json({ value: [{
      adx_entitypermissionid: "synthetic-permission", adx_name: "Synthetic read", adx_entityname: "fixture_order", adx_read: true,
      adx_entitypermission_webrole: [{ adx_webroleid: roleId }],
    }] });
    throw new Error(`Unhandled test transport request: ${url.href}`);
  };
  const store = new Store(join(root, "state")); await store.initialize(); await store.saveTarget(target);
  const engine = new Engine(store, new ProbeRuntime(store), { fetcher, credential: { getToken: async () => ({ token: "synthetic-test-token" }) } });
  return { engine, store, target, settings, writes, sourcePath, failSecond: () => { failSecond = true; } };
}

test("live approval is disabled before any credentials or settings write", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id);
  assert.equal(plan.status, "READY", plan.error ?? JSON.stringify(plan.plan?.exceptions));
  assert.ok(plan.plan);
  await assert.rejects(fixture.engine.approve(plan.id, plan.plan.hash, true), /Direct live updates are disabled/);
  assert.equal((await fixture.store.mission(plan.id))?.status, "READY");
  assert.equal(fixture.writes.length, 0);
});

test("sibling enabled-setting drift cannot result in a live write", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id); assert.ok(plan.plan);
  const enabled = fixture.settings.find(row => row.name === "Webapi/fixture_order/enabled");
  assert.ok(enabled);
  enabled.value = "false";
  enabled.etag = 'W/"2"';
  await assert.rejects(fixture.engine.approve(plan.id, plan.plan.hash, true), /Direct live updates are disabled/);
  assert.equal(fixture.writes.length, 0);
});

test("external application is declared separately and read back without a live write", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id); assert.ok(plan.plan);
  await assert.rejects(fixture.engine.verify(plan.id), /applied externally/);
  await assert.rejects(fixture.engine.verifyExternal(plan.id, "0".repeat(64), true, "Reviewed external change"), /exact reviewed plan/);
  const change = plan.plan.changes[0]; assert.ok(change);
  const row = fixture.settings.find(setting => setting.id === change.settingId); assert.ok(row);
  row.value = change.after; row.etag = 'W/"2"';
  await fixture.engine.verifyExternal(plan.id, plan.plan.hash, true, "Applied via approved process");
  const verified = await fixture.engine.wait(plan.id);
  assert.equal(verified.status, "CONFIG_VERIFIED", verified.error);
  assert.equal(verified.external?.planHash, plan.plan.hash);
  assert.equal(verified.applied.length, 0);
  assert.equal(verified.verification?.readBackPassed, true);
  assert.equal(verified.verification?.complete, false);
  assert.equal(verified.verification?.scope, "read-only");
  assert.equal(fixture.writes.length, 0);
});

test("external reconciliation rejects changed targets and reports failed read-back", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id); assert.ok(plan.plan);
  await fixture.store.saveTarget({ ...fixture.target, siteUrl: "https://other.powerappsportals.com" });
  await assert.rejects(fixture.engine.verifyExternal(plan.id, plan.plan.hash, true, "Applied via approved process"), /Target configuration changed/);
  await fixture.store.saveTarget(fixture.target);
  await fixture.engine.verifyExternal(plan.id, plan.plan.hash, true, "Applied via approved process");
  const result = await fixture.engine.wait(plan.id);
  assert.equal(result.status, "FAILED");
  assert.equal(result.verification?.readBackPassed, false);
  assert.equal(result.verification?.complete, false);
  assert.equal(fixture.writes.length, 0);
});

test("production requires a separate exact confirmation before scheduling writes", async t => {
  const fixture = await liveFixture(t);
  fixture.target.environment = "prod"; await fixture.store.saveTarget(fixture.target);
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id); assert.ok(plan.plan);
  await assert.rejects(fixture.engine.approve(plan.id, plan.plan.hash, true), /APPLY PROD/);
  await assert.rejects(fixture.engine.approve(plan.id, plan.plan.hash, true, `APPLY PROD ${fixture.target.siteId}`), /Direct live updates are disabled/);
  await assert.rejects(fixture.engine.verifyExternal(plan.id, plan.plan.hash, true, "Applied via approved process"), /APPLY PROD/);
  assert.equal((await fixture.store.mission(plan.id))?.status, "READY");
  assert.equal(fixture.writes.length, 0);
});

test("a requested stop persists a cancelled mission before any environment write", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  fixture.engine.cancel(created.id);
  const stopped = await fixture.engine.wait(created.id);
  assert.equal(stopped.status, "CANCELLED");
  assert.equal(stopped.applied.length, 0);
  assert.equal(fixture.writes.length, 0);
  assert.match(stopped.events.at(-1)?.message ?? "", /Stopped after the current step/);
});

test("writer is disabled before token acquisition even for a model-bound update", async () => {
  const target = { orgUrl: "https://test.crm.dynamics.com" };
  const change = { settingId: randomUUID(), name: "Webapi/account/fields", table: "account", before: "*", after: "name", evidence: [] };
  let tokenRequests = 0;
  const credential = { getToken: async () => { tokenRequests++; return { token: "synthetic-token" }; } };
  await assert.rejects(writeSetting(target, { prefix: "adx", settingsSet: "adx_sitesettings", settingsId: "adx_sitesettingid", nameAttribute: "adx_name", valueAttribute: "adx_value" }, { ...change, etag: 'W/"1"' }, credential), /Direct live updates are disabled/);
  assert.equal(tokenRequests, 0);
});

test("cockpit API requires its local key, rejects cross-origin mutation, and does not expose session state", async t => {
  const root = await mkdtemp(join(tmpdir(), "power-pages-cockpit-http-test-"));
  const key = sha("synthetic-test-access-key");
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: root, accessKey: key, toolCapabilities: [] });
  t.after(async () => { await cockpit.close(); await rm(root, { recursive: true, force: true }); });
  assert.equal((await fetch(`${cockpit.origin}/health`)).status, 200);
  assert.equal((await fetch(`${cockpit.origin}/api/state`)).status, 401);
  assert.equal((await fetch(`${cockpit.origin}/api/instance`)).status, 401);
  const notice = await fetch(`${cockpit.origin}/disclaimer`);
  assert.equal(notice.status, 200);
  assert.match(notice.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(await notice.text(), await readFile("DISCLAIMER.md", "utf8"));
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json" };
  const denied = await fetch(`${cockpit.origin}/api/missions`, { method: "POST", headers: { ...headers, Origin: "https://unrelated.example.invalid" }, body: '{"synthetic":true}' });
  assert.equal(denied.status, 403);
  const created = await fetch(`${cockpit.origin}/api/missions`, { method: "POST", headers, body: '{"synthetic":true}' });
  assert.equal(created.status, 202);
  const identity = z.object({ id: z.string() }).parse(await created.json());
  await cockpit.engine.wait(identity.id);
  const state = await fetch(`${cockpit.origin}/api/state`, { headers });
  assert.equal(state.status, 200);
  const text = await state.text();
  assert.equal(text.includes("cookies"), false);
  assert.equal(text.includes(key), false);
  const record = await readFile(join(root, "missions", `${identity.id}.json`), "utf8");
  assert.match(record, /"mode": "synthetic"/);
});

test("local reopen verifies the private record and never returns the access key through HTTP", async t => {
  const root = await mkdtemp(join(tmpdir(), "power-pages-cockpit-reopen-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: root, toolCapabilities: [] });
  t.after(async () => { await cockpit.close(); await rm(root, { recursive: true, force: true }); });
  const filename = join(root, "server.lock");
  const original = await readFile(filename, "utf8");
  const record = z.object({ nonce: z.string().uuid(), origin: z.string(), accessKey: z.string() }).passthrough().parse(JSON.parse(original));
  const running = await runningCockpit(root);
  assert.ok(running);
  assert.equal(running.origin, cockpit.origin);
  assert.equal(new URLSearchParams(new URL(running.launchUrl).hash.slice(1)).get("key"), cockpit.accessKey);
  const response = await fetch(`${cockpit.origin}/api/instance`, { headers: { Authorization: `Bearer ${cockpit.accessKey}` } });
  const text = await response.text();
  assert.equal(response.status, 200);
  assert.equal(text.includes(cockpit.accessKey), false);
  assert.equal(JSON.parse(text).nonce, record.nonce);
  try {
    await writeFile(filename, JSON.stringify({ ...record, origin: "https://unrelated.example.invalid" }));
    await assert.rejects(runningCockpit(root), /no valid private launch record/);
    await writeFile(filename, JSON.stringify({ ...record, accessKey: "0".repeat(64) }));
    await assert.rejects(runningCockpit(root), /could not authenticate/);
    await writeFile(filename, JSON.stringify({ ...record, nonce: randomUUID() }));
    await assert.rejects(runningCockpit(root), /identity does not match/);
  } finally {
    await writeFile(filename, original);
  }
  await assert.rejects(startCockpit({ root: resolve("."), port: 0, dataDirectory: root, toolCapabilities: [] }), /already owns/);
  assert.equal(await readFile(filename, "utf8"), original);
  const wrongPort = Number(new URL(cockpit.origin).port) === 65535 ? 65534 : 65535;
  await assert.rejects(promisify(execFile)(process.execPath,
    ["cli.ts", "serve", "--open", "--port", String(wrongPort), "--data-dir", root], { cwd: resolve(".") }), /already has an instance on/);
});

test("a stopped instance has no reopen record and stale locks can be replaced", async t => {
  const root = await directory(t);
  assert.equal(await runningCockpit(root), undefined);
  let exitedPid: number | undefined;
  await new Promise<void>((resolveExit, reject) => {
    const child = execFile(process.execPath, ["-e", ""], error => error ? reject(error) : resolveExit());
    exitedPid = child.pid;
  });
  assert.ok(exitedPid);
  await writeFile(join(root, "server.lock"), JSON.stringify({ pid: exitedPid, nonce: randomUUID() }));
  assert.equal(await runningCockpit(root), undefined);
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: root, toolCapabilities: [] });
  await cockpit.close();
  assert.equal(await runningCockpit(root), undefined);
  await assert.rejects(promisify(execFile)(process.execPath, ["cli.ts", "open", "--data-dir", root], { cwd: resolve(".") }), /No running PortalScope instance/);
});
