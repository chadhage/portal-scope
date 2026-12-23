import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { inventory, scan as fixtureScan, sha } from "../fixtures/factory.ts";
import { Engine, evidenceFor, syntheticSource } from "../cockpit/engine.ts";
import { reportFor } from "../cockpit/report.ts";
import { Runtime } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { runningCockpit, startCockpit } from "../cockpit/server.ts";
import { inventorySchema, missionSchema, scanSchema, targetInputSchema } from "../cockpit/types.ts";
import type { CockpitScan, RuntimeCheck, Target } from "../cockpit/types.ts";
import { writeSetting } from "../cockpit/write.ts";
import { makePlan, reviewCalls } from "../cockpit/plan.ts";
import { downloadSource, readSource } from "../cockpit/source.ts";
import { canonical } from "../core/types.ts";
import { choose, guidedEvidence, initialState, suggest } from "../cockpit/ui/guided.ts";

async function directory(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(resolve(".yellow-cockpit-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("canonical digests distinguish ordered sequences but ignore object key order", () => {
  assert.notEqual(canonical({ steps: ["fill", "submit"] }), canonical({ steps: ["submit", "fill"] }));
  assert.equal(canonical({ b: 2, a: 1 }), canonical({ a: 1, b: 2 }));
});

test("custom activity tables cannot produce inherited-only migration proposals", () => {
  const inv = inventory(), scan = fixtureScan();
  const target: Target = { ...targetInputSchema.parse({ name: "Activity", environment: "uat",
    orgUrl: "https://test.crm.dynamics.com", siteUrl: inv.siteUrl, siteId: randomUUID() }),
    id: randomUUID(), createdAt: new Date().toISOString() };
  inv.settings.find(row => row.name === "Webapi/fixture_order/fields")!.value = "*";
  inv.tables[0]!.customActivity = true;
  const plan = makePlan(target, inventorySchema.parse(inv), scan, []);
  assert.ok(plan.exceptions.some(row => row.code === "CUSTOM_ACTIVITY_REVIEW" && row.table === "fixture_order"));
  assert.equal(plan.changes.some(row => row.table === "fixture_order"), false);
});

test("plan bindings preserve optional qualification, normalize sets, and retain ordered views", () => {
  const inv = inventory(), scan: CockpitScan = fixtureScan();
  const target: Target = { ...targetInputSchema.parse({ name: "Binding", environment: "uat",
    orgUrl: "https://test.crm.dynamics.com", siteUrl: inv.siteUrl, siteId: randomUUID() }),
    id: randomUUID(), createdAt: new Date().toISOString() };
  inv.columnSecurity = { contractVersion: 1, authorizationModel: "power-pages", status: "UNKNOWN",
    collectedAt: new Date().toISOString(), evidenceReferences: ["ref:b", "ref:a"], reasons: ["Unqualified"],
    controls: [{ id: "one", table: "fixture_order", column: "fixture_name", roleIds: ["b", "a"], privileges: ["read", "update"] }] };
  scan.provenance = { contractVersion: 1, acquisition: "operator-local", status: "LINKED",
    sourceHash: scan.sourceHash, orgUrl: target.orgUrl, siteId: target.siteId, releaseId: "release",
    artifactHash: sha("artifact"), buildId: "build", evidenceReferences: ["ref:b", "ref:a"], recordedAt: new Date().toISOString() };
  assert.deepEqual(inventorySchema.parse(inv).columnSecurity, inv.columnSecurity);
  assert.deepEqual(scanSchema.parse(scan).provenance, scan.provenance);
  assert.equal(inventorySchema.parse(inventory()).columnSecurity, undefined);
  assert.equal(Object.hasOwn(scanSchema.parse({ ...fixtureScan(), manifest: undefined }), "manifest"), false);
  assert.equal(scanSchema.safeParse({ ...fixtureScan(), manifest: [{ path: "bad", disposition: "unknown", fingerprint: sha("bad") }] }).success, false);
  const hash = () => makePlan(target, inv, scan, [], true).hash;
  const initial = hash();
  inv.settings.reverse(); inv.tables.reverse(); inv.roles.reverse(); inv.permissions.reverse();
  inv.columnSecurity.controls[0]!.roleIds.reverse(); inv.columnSecurity.controls[0]!.privileges.reverse();
  inv.columnSecurity.evidenceReferences.reverse(); scan.provenance.evidenceReferences.reverse();
  for (const table of inv.tables) { table.attributes.reverse(); table.lookupAttributes.reverse(); }
  assert.equal(hash(), initial);
  scan.provenance.releaseId = "other-release"; assert.notEqual(hash(), initial);
  scan.provenance.releaseId = "release";
  inv.columnSecurity.controls[0]!.column = "fixture_private"; assert.notEqual(hash(), initial);
  inv.columnSecurity.controls[0]!.column = "fixture_name";
  const table = inv.tables[0]!;
  table.view = { id: "view", name: "view", public: true, active: true, columns: ["one", "two"] };
  const ordered = hash(); table.view.columns.reverse(); assert.notEqual(hash(), ordered);
  scan.manifest = [{ path: "calls.js", disposition: "analyzed", fingerprint: sha("calls") },
    { path: "dependencies", disposition: "excluded-tree", fingerprint: sha("exclusion-policy") }];
  assert.deepEqual(scanSchema.parse(scan).manifest, scan.manifest);
  const manifestBound = hash();
  scan.manifest.reverse(); assert.equal(hash(), manifestBound);
  scan.manifest[0]!.fingerprint = sha("changed-exclusion"); assert.notEqual(hash(), manifestBound);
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
  const html = reportFor(verified);
  assert.match(html, /SYNTHETIC SIMULATION/);
  assert.match(html, /Recorded application is a simulation only/);
  assert.ok(html.includes(evidenceFor(verified).integrity.sha256));
  assert.ok(html.includes(verified.plan!.changes[0]!.after));
  assert.match(html, /Verification dimensions/);
  const embedded = html.match(/<summary>Show embedded evidence JSON<\/summary><pre>([\s\S]*?)<\/pre>/)?.[1];
  assert.ok(embedded);
  const unescaped = embedded.replaceAll("&lt;", "<").replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&amp;", "&");
  assert.deepEqual(JSON.parse(unescaped), evidenceFor(verified));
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
  assert.equal(legacyLive.verification?.dimensions?.provenance.status, "UNKNOWN");
  assert.equal(legacyLive.verification?.dimensions?.columnSecurity.status, "UNKNOWN");
  const liveHtml = reportFor(legacyLive);
  assert.match(liveHtml, /RECORDED LIVE ANALYSIS/);
  assert.match(liveHtml, /not an approval or production sign-off/);
  assert.match(liveHtml, /independently authorized external process/);
  assert.match(liveHtml, /CONFIG_VERIFIED/);
  const missingDimensions = structuredClone(legacyLive);
  delete missingDimensions.verification!.dimensions;
  const legacyScoped = missionSchema.parse(missingDimensions);
  assert.equal(legacyScoped.verification?.dimensions?.signOff.status, "UNKNOWN");
  assert.equal(legacyScoped.verification?.complete, false);
});

test("unsupported calls block application until a review matches the source hash", async t => {
  const store = new Store(await directory(t)); await store.initialize();
  const engine = new Engine(store);
  const created = await engine.create(undefined, true);
  const blocked = await engine.wait(created.id);
  assert.equal(blocked.status, "BLOCKED");
  assert.ok(blocked.plan);
  const hostile = structuredClone(blocked);
  hostile.target.name = `<img src=x onerror="alert(1)">`;
  hostile.warnings.push("password=fixture-secret");
  const html = reportFor(hostile);
  assert.match(html, /BLOCKED/);
  assert.match(html, /Plan exceptions/);
  assert.match(html, /No runtime checks recorded/);
  assert.match(html, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.doesNotMatch(html, /<img src=x|fixture-secret/);
  const incomplete = structuredClone(hostile);
  delete incomplete.plan;
  delete incomplete.scan;
  delete incomplete.inventory;
  incomplete.error = "Source collection stopped before inventory was recorded.";
  const incompleteHtml = reportFor(incomplete);
  assert.match(incompleteHtml, /Plan not recorded; exceptions have not been assessed/);
  assert.match(incompleteHtml, /Source scan not recorded/);
  assert.match(incompleteHtml, /Source collection stopped before inventory was recorded/);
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
  const amended = await engine.resolve(blocked.id, { ...review, sourceHash: call.sourceHash,
    columns: { fixture_order: ["fixture_name", "fixture_private"] } });
  assert.equal(amended.resolutions.length, 1);
  assert.ok(amended.plan?.changes[0]?.after.split(",").includes("fixture_private"));
  assert.notEqual(amended.plan?.hash, ready.plan?.hash);
  const reviewHtml = reportFor(amended);
  assert.ok(reviewHtml.includes(`call ${call.id}; source SHA-256 ${call.sourceHash}`));
  assert.doesNotMatch(reviewHtml, /Reviewed this synthetic dynamic request against its fixture/);
});

test("decision guide groups recorded gaps without asserting workload failures or hiding other findings", async t => {
  const store = new Store(await directory(t)); await store.initialize();
  const engine = new Engine(store);
  const created = await engine.create(undefined, true);
  const blocked = await engine.wait(created.id);
  assert.ok(blocked.inventory && blocked.scan && blocked.plan);
  const sample = structuredClone(blocked);
  sample.scan!.files = [];
  sample.scan!.calls = [];
  sample.inventory!.settings.find(row => row.name === "Webapi/fixture_order/fields")!.value = "fixture_name";
  sample.inventory!.errors = [
    "Missing display name 'adx_name' for adx_entitypermission(first); inventory is incomplete.",
    "Missing display name 'adx_name' for adx_entitypermission(second); inventory is incomplete.",
    "Malformed Web API setting name: Webapi/fixture_order/other",
  ];
  sample.plan!.currentGates = [
    { id: "G1", passed: false, failures: [{ code: "CUSTOM_ACTIVITY_REVIEW", table: "fixture_order", message: "Review activity" }] },
    { id: "G2", passed: false, failures: [
      { code: "INVALID_COLUMN", table: "fixture_order", message: "Not an attribute logical name: _fixture_owner_value" },
      { code: "INVALID_COLUMN", table: "fixture_order", message: "Not an attribute logical name: fixture_missing" },
    ] },
  ];
  sample.plan!.exceptions = [
    { id: "caller", code: "NO_CALLER_EVIDENCE", table: "fixture_order", message: "No caller" },
    { id: "duplicate", code: "INVALID_COLUMN", table: "fixture_order", message: "Not an attribute logical name: _fixture_owner_value" },
    { id: "other", code: "INVALID_REQUEST_COLUMN", table: "fixture_order", message: "Review request" },
  ];
  const html = reportFor(sample);
  assert.match(html, /0 source file\(s\) and 0 API call site\(s\) recorded/);
  assert.match(html, /2 collected; 0 contain an asterisk/);
  assert.match(html, /2 recorded missing-display-name warning\(s\)/);
  assert.match(html, /2 distinct recorded finding\(s\)/);
  assert.match(html, /Additional finding categories: INVALID_REQUEST_COLUMN/);
  assert.match(html, /PT-04 — Custom activity selection/);
  assert.match(html, /This report does not establish that this condition exists/);
  assert.doesNotMatch(html, /\b(?:FMEA|RPN)\b/);
  assert.match(html, /1\. Staying as-is and doing nothing/);
  assert.match(html, /2\. Recommended action/);
  assert.doesNotMatch(html, /3\. Alternative/);
  assert.match(html, /not live workload evidence/);
  assert.match(html, /learn\.microsoft\.com\/en-us\/power-pages\/configure\/web-api-overview#limitations/);
  assert.doesNotMatch(html, /PT-00 — Wildcard in recorded fields settings/);

  sample.inventory!.settings.find(row => row.name === "Webapi/fixture_order/fields")!.value = "*";
  const wildcard = reportFor(sample);
  assert.match(wildcard, /PT-00 — Wildcard in recorded fields settings/);
  assert.match(wildcard, /subject to applicable exemptions/);
  assert.doesNotMatch(wildcard, /\b(?:FMEA|RPN)\b/);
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
async function liveFixture(t: { after(fn: () => Promise<void>): void }, bothWildcard = false, runtimeFactory?: (store: Store) => Runtime,
  cacheRetryDelay: (milliseconds: number) => Promise<void> = async () => {}) {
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
  const permissionNames: (string | null)[] = ["Synthetic read"];
  const missingMetadata = new Set<string>();
  const writes: { id: string; value: string; etag: string | null }[] = [];
  let failSecond = false;
  let failReadBack = false;
  let roleName = "Synthetic reader";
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
    if (name && missingMetadata.has(name)) return new Response(null, { status: 404 });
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
      return Response.json({ LogicalName: name, EntitySetName: set, PrimaryIdAttribute: `${name}id`,
        IsActivity: fixture.tables.some(table => table.logicalName === name && table.customActivity),
        IsCustomEntity: name.startsWith("fixture_") });
    }
    if (path.startsWith("adx_websites(")) return Response.json({ adx_websiteid: target.siteId });
    if (path === "adx_sitesettings" && failReadBack) throw new Error("Fixture final read-back unavailable");
    if (path === "adx_sitesettings") return Response.json({ value: settings.map(row => ({
      adx_sitesettingid: row.id, adx_name: row.name, adx_value: row.value, "@odata.etag": row.etag,
    })) });
    if (path === "adx_webroles") return Response.json({ value: [{ adx_webroleid: roleId, adx_name: roleName, adx_authenticatedusersrole: true }] });
    if (path === "adx_entitypermissions") return Response.json({ value: permissionNames.map((name, index) => ({
      adx_entitypermissionid: index ? `synthetic-permission-${index}` : "synthetic-permission",
      adx_name: name, adx_entityname: "fixture_order", adx_read: true,
      adx_entitypermission_webrole: [{ adx_webroleid: roleId }],
    })) });
    throw new Error(`Unhandled test transport request: ${url.href}`);
  };
  const store = new Store(join(root, "state")); await store.initialize(); await store.saveTarget(target);
  const engine = new Engine(store, runtimeFactory?.(store) ?? new ProbeRuntime(store), {
    fetcher, credential: { getToken: async () => ({ token: "synthetic-test-token" }) }, cacheRetryDelay,
  });
  return { engine, store, target, settings, writes, sourcePath, fixtureInventory: fixture,
    permissionNames, missingMetadata,
    failSecond: () => { failSecond = true; }, failReadBack: () => { failReadBack = true; },
    driftSecurity: () => { roleName = "Changed reader"; } };
}

test("fabricated mixed-configuration scenarios retain collection-to-report gaps without claiming workload failure", async t => {
  for (const scenario of ["wildcard", "explicit-only", "duplicate-empty-and-missing-metadata", "unrecognized-setting"] as const) {
    await t.test(scenario, async t => {
      const fixture = await liveFixture(t);
      t.after(() => fixture.engine.shutdown());
      await rm(join(fixture.sourcePath, "site.js"));
      fixture.permissionNames.splice(0, fixture.permissionNames.length, ...Array<string | null>(128).fill(null));
      fixture.fixtureInventory.tables[0]!.customActivity = true;
      fixture.settings.find(row => row.name === "Webapi/fixture_order/fields")!.value =
        "fixture_orderid,_fixture_ownerid_value,fixture_missing";
      fixture.settings.find(row => row.name === "Webapi/fixture_person/fields")!.value =
        scenario === "wildcard" ? "*" : "fixture_personid,fixture_missing";
      fixture.settings.push({ id: randomUUID(), name: "Webapi/error/innererror", value: "false", etag: 'W/"1"' });
      if (scenario === "duplicate-empty-and-missing-metadata") {
        const fields = fixture.settings.find(row => row.name === "Webapi/fixture_person/fields")!;
        fields.value = "";
        fixture.settings.push({ ...fields, id: randomUUID() });
        fixture.missingMetadata.add("fixture_person");
      }
      if (scenario === "unrecognized-setting") fixture.settings.push({
        id: randomUUID(), name: "Webapi/fixture_order/fixture_unknownoption", value: "true", etag: 'W/"1"',
      });

      const created = await fixture.engine.create(fixture.target);
      const blocked = await fixture.engine.wait(created.id);
      assert.equal(blocked.status, "BLOCKED", blocked.error);
      assert.ok(blocked.inventory && blocked.scan && blocked.plan);
      assert.equal(blocked.inventory.permissions.length, 128);
      assert.ok(blocked.inventory.permissions.every(row => row.name.startsWith("[Unnamed adx_entitypermission(")));
      assert.equal(blocked.inventory.tables.some(table => table.logicalName === "error"), false);
      assert.equal(blocked.inventory.columnSecurity?.status, "UNKNOWN");
      assert.equal(blocked.scan.files.length, 0);
      assert.equal(blocked.scan.calls.length, 0);
      assert.equal(blocked.plan.changes.length, 0);
      assert.equal(blocked.verification, undefined);
      assert.deepEqual(blocked.applied, []);
      assert.deepEqual(
        blocked.plan.exceptions.filter(row => row.code === "INVENTORY_INCOMPLETE").map(row => row.message),
        blocked.inventory.errors,
      );
      const codes = new Set(blocked.plan.exceptions.map(row => row.code));
      for (const code of ["INVENTORY_INCOMPLETE", "EMPTY_SCAN", "CUSTOM_ACTIVITY_REVIEW", "INVALID_COLUMN"]) {
        assert.ok(codes.has(code), code);
      }
      assert.equal(codes.has("WILDCARD"), scenario === "wildcard");
      if (scenario === "duplicate-empty-and-missing-metadata") {
        assert.ok(codes.has("DUPLICATE_SETTING") && codes.has("EMPTY_ALLOW_LIST"));
        assert.ok(blocked.inventory.errors.some(error => error === "Table metadata not found: fixture_person"));
      }
      if (scenario === "unrecognized-setting") assert.ok(blocked.inventory.errors.some(error =>
        error === "Malformed Web API setting name: Webapi/fixture_order/fixture_unknownoption"));

      const evidence = guidedEvidence(blocked);
      const wildcardAnswer = suggest("wildcard", evidence)?.choice;
      assert.equal(wildcardAnswer, scenario === "wildcard" ? "yes" : "no");
      assert.equal(suggest("callers", evidence)?.choice, "no");
      if (wildcardAnswer === "no") assert.equal(choose(initialState(), wildcardAnswer).current, "not-affected");
      const exported = evidenceFor(blocked);
      const { integrity, ...content } = exported;
      assert.equal(integrity.sha256, sha(JSON.stringify(content)));
      assert.ok(exported.mission.exportEvidence?.missingDimensions.includes("runtime"));
      const html = reportFor(blocked);
      const guide = html.split("<section><h2>Decision guide</h2>")[1]!.split("</section>")[0]!;
      for (const id of ["PT-01", "PT-02", "PT-03", "PT-04", "PT-05"]) assert.ok(guide.includes(id), id);
      assert.equal(guide.includes("PT-00"), scenario === "wildcard");
      assert.equal(guide.includes("PT-06"), scenario === "unrecognized-setting");
      assert.match(guide, /128 recorded missing-display-name warning\(s\)/);
      assert.match(guide, /Access metadata is incomplete, but the Web API settings collection completed separately/);
      assert.match(guide, /No workload failure is established by missing source/);
      assert.match(guide, /Missing names alone do not prove that permissions are broken/);
      assert.match(guide, /1\. Staying as-is and doing nothing/);
      assert.match(guide, /2\. Recommended action/);
      assert.match(html, /Settings collection/);
      assert.match(html, /Roles and permissions/);
      assert.match(html, /No runtime checks recorded/);
      assert.ok(html.includes(exported.integrity.sha256));
      const report = join(fixture.store.directory, "fabricated-evidence.json");
      await writeFile(report, JSON.stringify(exported));
      const verified = await promisify(execFile)(process.execPath, ["cli.ts", "verify", report], { cwd: resolve(".") });
      assert.match(verified.stdout, /"integrity": "verified"/);
      const reloaded = await new Store(fixture.store.directory).mission(blocked.id);
      assert.equal(reloaded?.status, "BLOCKED");
      assert.deepEqual(reloaded?.plan?.exceptions, blocked.plan.exceptions);
      await assert.rejects(fixture.engine.approve(blocked.id, blocked.plan.hash, true), /not ready/);
      await assert.rejects(fixture.engine.verify(blocked.id), /complete, unblocked mission/);
      assert.deepEqual(fixture.writes, []);
    });
  }
});

test("fabricated recovery recollects supplied evidence and never promotes read-back to live sign-off", async t => {
  const fixture = await liveFixture(t);
  t.after(() => fixture.engine.shutdown());
  await rm(join(fixture.sourcePath, "site.js"));
  fixture.permissionNames.splice(0, fixture.permissionNames.length, null);
  const first = await fixture.engine.create(fixture.target);
  const blocked = await fixture.engine.wait(first.id);
  assert.equal(blocked.status, "BLOCKED");
  assert.ok(blocked.plan?.exceptions.some(row => row.code === "NO_CALLER_EVIDENCE"));

  await writeFile(join(fixture.sourcePath, "site.js"), syntheticSource);
  fixture.permissionNames.splice(0, fixture.permissionNames.length, "Fabricated named permission");
  const second = await fixture.engine.create(fixture.target);
  const ready = await fixture.engine.wait(second.id);
  assert.equal(ready.status, "READY", ready.error ?? JSON.stringify(ready.plan?.exceptions));
  assert.ok(ready.plan);
  assert.equal(ready.plan.changes.length, 1);
  await assert.rejects(fixture.engine.approve(ready.id, ready.plan.hash, true), /Direct live updates are disabled/);
  for (const change of ready.plan.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
  await fixture.engine.verifyExternal(ready.id, ready.plan.hash, true, "Hypothetical external change to fabricated inputs only.");
  const reconciled = await fixture.engine.wait(ready.id);
  assert.equal(reconciled.status, "CONFIG_VERIFIED");
  assert.equal(reconciled.verification?.readBackPassed, true);
  assert.equal(reconciled.verification?.complete, false);
  assert.equal(reconciled.verification?.dimensions?.provenance.status, "UNKNOWN");
  assert.equal(reconciled.verification?.dimensions?.columnSecurity.status, "UNKNOWN");
  assert.equal(reconciled.verification?.dimensions?.runtime.status, "UNVERIFIED");
  assert.equal(reconciled.verification?.dimensions?.signOff.status, "UNKNOWN");
  assert.equal((await fixture.store.mission(blocked.id))?.status, "BLOCKED");
  assert.match(reportFor(reconciled), /signOff: UNKNOWN/);
  assert.deepEqual(fixture.writes, []);
});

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

test("reports distinguish no proposed changes from incomplete source and unsupported columns", async t => {
  const fixture = await liveFixture(t);
  for (const setting of fixture.settings) {
    setting.value = fixture.fixtureInventory.settings.find(row => row.name === setting.name)!.value;
  }
  const created = await fixture.engine.create(fixture.target);
  const unchanged = await fixture.engine.wait(created.id);
  assert.equal(unchanged.status, "CONFIG_VERIFIED");
  assert.deepEqual(unchanged.plan?.changes, []);
  const unchangedHtml = reportFor(unchanged);
  assert.match(unchangedHtml, /No changes proposed in this plan\. This does not establish a clean environment/);
  assert.match(unchangedHtml, /signOff: UNKNOWN/);

  await writeFile(join(fixture.sourcePath, "bad.yml"), "settings: [");
  await writeFile(join(fixture.sourcePath, "site.js"),
    'fetch("/_api/fixture_orders?$select=fixture_missing", {method: activeMethod});');
  const next = await fixture.engine.create(fixture.target);
  const blocked = await fixture.engine.wait(next.id);
  assert.equal(blocked.status, "BLOCKED");
  const html = reportFor(blocked);
  assert.match(html, /SCAN_INCOMPLETE: Invalid YAML in bad\.yml/);
  assert.match(html, /unknown method; fixture_orders; columns fixture_order: fixture_missing/);
  assert.match(html, /INVALID_REQUEST_COLUMN:[^<]*; table fixture_order; call site\.js:/);
  assert.equal(fixture.writes.length, 0);
});

test("source drift cannot reuse a locally reviewed call or a previously reviewed external plan", async t => {
  const fixture = await liveFixture(t);
  const source = join(fixture.sourcePath, "site.js");
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id);
  const request = plan.scan!.calls[0]!;
  const review = { callId: request.id, sourceHash: request.sourceHash, method: "GET" as const,
    url: request.url!, entitySet: request.entitySet!, columns: request.columns,
    note: "Confirmed navigation and requested columns in the local fixture.", confirmed: true as const };
  const reviewed = await fixture.engine.resolve(plan.id, review);
  assert.equal(reviewed.status, "READY");
  await writeFile(source, `${syntheticSource}\n// a newly collected release is required`);
  await assert.rejects(fixture.engine.resolve(plan.id, review), /Source has changed/);
  await fixture.engine.verifyExternal(plan.id, reviewed.plan!.hash, true, "External process declared a settings update");
  const result = await fixture.engine.wait(plan.id);
  assert.equal(result.status, "FAILED");
  assert.equal(result.verification?.complete, false);
  assert.match(result.verification?.invalidationReasons?.join("; ") ?? "", /Source changed before verification/);
  assert.equal(result.external?.outcome?.state, "UNKNOWN");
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

test("no-ETag external application is declared separately and read back without a live write", async t => {
  const fixture = await liveFixture(t);
  for (const setting of fixture.settings) setting.etag = "";
  const created = await fixture.engine.create(fixture.target);
  const plan = await fixture.engine.wait(created.id); assert.ok(plan.plan);
  assert.equal(plan.status, "READY");
  assert.equal(plan.plan.changes[0]?.etag, undefined);
  await assert.rejects(fixture.engine.approve(plan.id, plan.plan.hash, true), /Direct live updates are disabled/);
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

test("engine cache retry retains unverified release/security coverage through reload and export", async t => {
  let probes = 0;
  class RetryRuntime extends Runtime {
    override async verify(): Promise<RuntimeCheck[]> {
      probes++;
      return [{ name: "GET cache probe", profile: "Fixture reader", status: probes === 1 ? "FAIL" : "PASS",
        httpStatus: probes === 1 ? 400 : 200, message: probes === 1 ? "Attribute not enabled" : "Cache refreshed" }];
    }
  }
  const fixture = await liveFixture(t, false, store => new RetryRuntime(store));
  const created = await fixture.engine.create(fixture.target);
  const planned = await fixture.engine.wait(created.id);
  for (const change of planned.plan!.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
  await fixture.engine.verifyExternal(created.id, planned.plan!.hash, true, "External settings-only application completed");
  await fixture.engine.wait(created.id);
  const reloaded = await new Store(fixture.store.directory).mission(created.id);
  assert.ok(reloaded);
  assert.equal(probes, 2);
  assert.equal(reloaded.status, "CONFIG_VERIFIED");
  assert.equal(reloaded.verification?.complete, false);
  const exported = evidenceFor(reloaded).mission;
  assert.equal(exported.verification?.runtime.filter(row => row.name === "Release and security coverage").length, 1);
  assert.equal(exported.verification?.runtime.find(row => row.name === "Release and security coverage")?.status, "UNVERIFIED");
  assert.ok(exported.exportEvidence?.missingDimensions.includes("provenance"));
  assert.ok(exported.exportEvidence?.missingDimensions.includes("columnSecurity"));
  assert.match(reportFor(reloaded), /Cache refreshed; HTTP 200/);
  assert.equal(fixture.writes.length, 0);
});

test("cache retry invalidates passing probes after final snapshot drift or failed read-back", async t => {
  for (const drift of ["reversion", "sibling", "security", "source", "failed read-back"] as const) {
    await t.test(drift, async t => {
      let probes = 0;
      let changeDuringProbe: () => Promise<void>;
      class RetryRuntime extends Runtime {
        override async verify(): Promise<RuntimeCheck[]> {
          probes++;
          if (probes === 1) await changeDuringProbe();
          return [{ name: "GET cache probe", profile: "Fixture reader", status: probes === 1 ? "FAIL" : "PASS",
            httpStatus: probes === 1 ? 400 : 200, message: probes === 1 ? "Attribute not enabled" : "Cache refreshed" }];
        }
      }
      const fixture = await liveFixture(t, false, store => new RetryRuntime(store));
      const created = await fixture.engine.create(fixture.target);
      const planned = await fixture.engine.wait(created.id);
      assert.ok(planned.plan);
      for (const change of planned.plan.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
      changeDuringProbe = async () => {
        if (drift === "reversion") fixture.settings.find(row => row.id === planned.plan!.changes[0]!.settingId)!.value = "*";
        if (drift === "sibling") fixture.settings.find(row => row.name === "Webapi/fixture_order/enabled")!.value = "false";
        if (drift === "security") fixture.driftSecurity();
        if (drift === "source") await writeFile(join(fixture.sourcePath, "site.js"), `${syntheticSource}\n// changed source`);
        if (drift === "failed read-back") fixture.failReadBack();
      };
      await fixture.engine.verifyExternal(created.id, planned.plan.hash, true, "External settings-only application completed");
      await fixture.engine.wait(created.id);
      const reloaded = await new Store(fixture.store.directory).mission(created.id);
      assert.ok(reloaded);
      assert.equal(probes, 2);
      assert.equal(reloaded.status, "FAILED");
      assert.ok(reloaded.verification?.invalidatedAt);
      assert.equal(reloaded.verification.dimensions?.configuration.status, "UNKNOWN");
      assert.equal(reloaded.verification.complete, false);
      assert.equal(reloaded.verification.runtime.some(row => row.name === "GET cache probe" && row.status === "PASS"), false);
      if (drift === "reversion" || drift === "failed read-back") assert.equal(reloaded.verification.readBackPassed, false);
      if (drift === "failed read-back") {
        assert.match(reloaded.error ?? "", /adx_sitesettings failed: network error or request timeout/);
        assert.equal(reloaded.external?.outcome?.state, "UNKNOWN");
      }
      if (drift === "security") assert.equal(reloaded.verification.securityUnchanged, false);
      assert.equal(reloaded.applied.length, 0);
      assert.equal(fixture.writes.length, 0);
    });
  }
});

test("cache retry exhaustion stays failed without replaying configured journey or mutation evidence", async t => {
  let clock = Date.now(), probes = 0;
  t.mock.method(Date, "now", () => clock);
  const journey: RuntimeCheck = { name: "Feature [journey:profile:one]", profile: "Fixture reader", status: "PASS", message: "Observed once" };
  const mutation: RuntimeCheck = { name: "POST [mutation:profile:one]", profile: "Fixture reader", status: "UNVERIFIED", message: "Not attributed" };
  class RetryRuntime extends Runtime {
    override async verify(_target: Target, _inv: Parameters<Runtime["verify"]>[1], _scan: Parameters<Runtime["verify"]>[2],
      _profiles: Parameters<Runtime["verify"]>[3], _journeys: Parameters<Runtime["verify"]>[4], readOnly = false): Promise<RuntimeCheck[]> {
      probes++;
      if (probes > 1) assert.equal(readOnly, true);
      return [{ name: "GET cache probe", profile: "Fixture reader", status: "FAIL", httpStatus: 400, message: "Attribute not enabled" },
        ...(probes === 1 ? [journey, mutation] : [])];
    }
  }
  const fixture = await liveFixture(t, false, store => new RetryRuntime(store), async milliseconds => { clock += milliseconds; });
  const created = await fixture.engine.create(fixture.target);
  const planned = await fixture.engine.wait(created.id);
  assert.ok(planned.plan);
  for (const change of planned.plan.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
  await fixture.engine.verifyExternal(created.id, planned.plan.hash, true, "External settings-only application completed");
  const result = await fixture.engine.wait(created.id);
  assert.equal(probes, 32);
  assert.equal(result.status, "FAILED");
  assert.equal(result.verification?.complete, false);
  assert.deepEqual(result.verification?.runtime.filter(row => /\[(journey|mutation):/.test(row.name)), [journey, mutation]);
  assert.equal(fixture.writes.length, 0);
});

test("unchanged cache retry preserves configured journey evidence with a fresh read-back binding", async t => {
  let probes = 0;
  const profileId = randomUUID(), journeyId = randomUUID();
  const journey: RuntimeCheck = { name: `Feature [journey:${profileId}:${journeyId}]`, profile: "Fixture reader", status: "PASS", message: "Observed once" };
  const mutation: RuntimeCheck = { name: `POST [mutation:${profileId}:one]`, profile: "Fixture reader", status: "UNVERIFIED", message: "Not attributed" };
  class RetryRuntime extends Runtime {
    override async verify(_target: Target, _inv: Parameters<Runtime["verify"]>[1], _scan: Parameters<Runtime["verify"]>[2],
      profiles: Parameters<Runtime["verify"]>[3], journeys: Parameters<Runtime["verify"]>[4], readOnly = false): Promise<RuntimeCheck[]> {
      probes++;
      assert.equal(readOnly, true);
      assert.equal(profiles[0]?.id, profileId);
      assert.equal(journeys[0]?.id, journeyId);
      return [{ name: "GET cache probe", profile: "Fixture reader", status: probes === 1 ? "FAIL" : "PASS",
        httpStatus: probes === 1 ? 400 : 200, message: probes === 1 ? "Attribute not enabled" : "Cache refreshed" },
        ...(probes === 1 ? [journey, mutation] : [])];
    }
  }
  const fixture = await liveFixture(t, false, store => new RetryRuntime(store));
  await fixture.store.saveProfile({ id: profileId, targetId: fixture.target.id, name: "Fixture reader",
    roleIds: [], anonymous: true, status: "ANONYMOUS" });
  await fixture.store.saveJourney({ id: journeyId, targetId: fixture.target.id, profileId, name: "Feature",
    isolatedNonproductionData: true, steps: [{ action: "goto", path: "/feature" }, { action: "visible", selector: "#feature-result" }] });
  const created = await fixture.engine.create(fixture.target);
  const planned = await fixture.engine.wait(created.id);
  assert.ok(planned.plan);
  for (const change of planned.plan.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
  await fixture.engine.verifyExternal(created.id, planned.plan.hash, true, "External settings-only application completed");
  const result = await fixture.engine.wait(created.id);
  assert.equal(probes, 2);
  assert.equal(result.status, "CONFIG_VERIFIED");
  assert.equal(result.verification?.dimensions?.configuration.status, "PASS");
  assert.equal(result.verification?.invalidatedAt, undefined);
  assert.equal(result.verification?.complete, false);
  assert.deepEqual(result.verification?.runtime.filter(row => /\[(journey|mutation):/.test(row.name)), [journey, mutation]);
  assert.equal(fixture.writes.length, 0);
});

test("engine handoff is persisted expiring read-only and refuses fresh sibling drift", async t => {
  const fixture = await liveFixture(t);
  const created = await fixture.engine.create(fixture.target);
  await fixture.engine.wait(created.id);
  const drafted = await fixture.engine.draftHandoff(created.id);
  assert.ok(drafted.handoff);
  const manifest = drafted.handoff.manifest;
  assert.deepEqual((await fixture.engine.draftHandoff(created.id)).handoff, drafted.handoff);
  const approved = await fixture.engine.approveHandoff(created.id, {
    target: manifest.target, planHash: manifest.planHash, artifactDigest: manifest.artifactDigest,
    confirmed: true, reviewer: "Fixture reviewer", note: "Reviewed settings-only fixture manifest",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const approvalId = approved.handoff!.approval!.id;
  await assert.rejects(fixture.engine.prepareHandoff(created.id, randomUUID()), /Exact current/);
  const prepared = await fixture.engine.prepareHandoff(created.id, approvalId);
  assert.ok(prepared.handoff?.preparedAt);
  assert.equal((await new Store(fixture.store.directory).mission(created.id))?.handoff?.approval?.id, approvalId);
  const source = join(fixture.sourcePath, "site.js");
  await writeFile(source, `${syntheticSource}\n// updated after approval`);
  await assert.rejects(fixture.engine.prepareHandoff(created.id, approvalId), /Source changed before handoff/);
  assert.equal((await fixture.store.mission(created.id))?.handoff?.preparedAt, undefined);
  await writeFile(source, syntheticSource);
  fixture.settings[0]!.value = "false";
  await assert.rejects(fixture.engine.prepareHandoff(created.id, approvalId), /drifted/);
  assert.equal((await fixture.store.mission(created.id))?.handoff?.preparedAt, undefined);
  const revoked = await fixture.engine.revokeHandoff(created.id, approvalId);
  assert.ok(revoked.handoff?.approval?.revokedAt);
  assert.equal((await fixture.engine.revokeHandoff(created.id, approvalId)).handoff?.approval?.revokedAt, revoked.handoff.approval.revokedAt);
  const revokedHtml = reportFor(revoked);
  assert.ok(revokedHtml.includes(`Approval revoked</dt><dd>${revoked.handoff.approval.revokedAt}</dd>`));
  assert.doesNotMatch(revokedHtml, /Fixture reviewer|Reviewed settings-only fixture manifest/);
  await assert.rejects(fixture.engine.prepareHandoff(created.id, approvalId), /revoked/);
  assert.equal(fixture.writes.length, 0);
});

test("external outcomes survive restart and duplicate declarations never schedule application", async t => {
  const fixture = await liveFixture(t, true);
  const created = await fixture.engine.create(fixture.target);
  const planned = await fixture.engine.wait(created.id);
  assert.ok(planned.scan && planned.inventory);
  planned.scan.provenance = {
    contractVersion: 1, acquisition: "operator-local", status: "LINKED", sourceHash: planned.scan.sourceHash,
    orgUrl: fixture.target.orgUrl, siteId: fixture.target.siteId, releaseId: "fixture-release",
    artifactHash: sha("fixture release artifact"), buildId: "fixture-build",
    evidenceReferences: ["fixture:release-record"], recordedAt: planned.createdAt,
  };
  planned.plan = makePlan(planned.target, planned.inventory, planned.scan, planned.resolutions);
  await fixture.store.saveMission(planned);
  const draft = await fixture.engine.draftHandoff(created.id);
  const manifest = draft.handoff!.manifest;
  assert.equal(manifest.changes.length, 2);
  const approved = await fixture.engine.approveHandoff(created.id, {
    target: manifest.target, planHash: manifest.planHash, artifactDigest: manifest.artifactDigest, confirmed: true,
    reviewer: "Fixture reviewer", note: "Reviewed both settings and local evidence",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });
  const input = { declarationId: randomUUID(), artifactDigest: manifest.artifactDigest, planHash: manifest.planHash,
    declaredStatus: "PARTIAL" as const, confirmed: true as const, note: "External operator reports a partial outcome" };
  await assert.rejects(fixture.engine.declareExternal(created.id, input), /prepared exact-target handoff/);
  await fixture.engine.prepareHandoff(created.id, approved.handoff!.approval!.id);
  await assert.rejects(fixture.engine.declareExternal(created.id, { ...input, artifactDigest: sha("other artifact") }),
    /prepared exact-target handoff/);
  const declared = await fixture.engine.declareExternal(created.id, input);
  assert.equal(declared.external?.outcome?.state, "UNKNOWN");
  assert.equal(declared.applied.length, 0);
  await assert.rejects(fixture.engine.verifyExternal(created.id, input.planHash, true, input.note), /versioned declaration already exists/);
  const restarted = new Engine(new Store(fixture.store.directory), new ProbeRuntime(fixture.store));
  assert.equal((await restarted.declareExternal(created.id, input)).external?.confirmedAt, declared.external?.confirmedAt);
  await assert.rejects(restarted.declareExternal(created.id, { ...input, declarationId: randomUUID() }), /already exists/);
  fixture.settings.find(row => row.id === manifest.changes[0]!.settingId)!.value = manifest.changes[0]!.after;
  await fixture.engine.verify(created.id);
  const partial = await fixture.engine.wait(created.id);
  assert.equal(partial.external?.outcome?.state, "PARTIAL");
  assert.equal(partial.verification?.complete, false);
  assert.equal(partial.status, "FAILED");
  const html = reportFor(partial);
  assert.match(html, /Declared status<\/dt><dd>PARTIAL/);
  assert.match(html, /Read-back outcome<\/dt><dd>PARTIAL/);
  assert.match(html, /Declared release<\/dt><dd>fixture-release/);
  assert.match(html, /provenance: UNVERIFIED/);
  for (const setting of partial.external!.outcome!.settings) assert.ok(html.includes(`${setting.settingId}: ${setting.state}`));
  assert.doesNotMatch(html, /External operator reports a partial outcome|Fixture reviewer/);
  const interrupted = { ...partial, status: "VERIFYING" as const };
  await fixture.store.saveMission(interrupted);
  await restarted.recover();
  const recovered = await new Store(fixture.store.directory).mission(created.id);
  assert.equal(recovered?.external?.declaration?.declaredStatus, "PARTIAL");
  assert.equal(recovered?.external?.outcome?.state, "UNKNOWN");
  assert.equal(recovered?.status, "FAILED");
  assert.equal(recovered?.verification, undefined);
  assert.equal(fixture.writes.length, 0);
});

test("fresh metadata drift invalidates prior runtime claims even when approved values still match", async t => {
    const fixture = await liveFixture(t);
    const created = await fixture.engine.create(fixture.target);
    const planned = await fixture.engine.wait(created.id);
    for (const change of planned.plan!.changes) fixture.settings.find(row => row.id === change.settingId)!.value = change.after;
    await fixture.engine.verifyExternal(created.id, planned.plan!.hash, true, "External process applied only the approved settings");
    const first = await fixture.engine.wait(created.id);
    assert.equal(first.status, "CONFIG_VERIFIED", first.error);
    assert.ok(first.verification?.runtime.some(row => row.name === "Injected test transport"));
    await fixture.store.saveTarget({ ...fixture.target, siteUrl: "https://changed.powerappsportals.com" });
    await assert.rejects(fixture.engine.verify(created.id), /Target configuration changed/);
    assert.ok((await fixture.store.mission(created.id))?.verification?.invalidatedAt);
    await fixture.store.saveTarget(fixture.target);
    fixture.fixtureInventory.tables[0]!.attributes.push("fixture_new_metadata_column");
    await fixture.engine.verify(created.id);
    const drifted = await fixture.engine.wait(created.id);
    assert.equal(drifted.verification?.readBackPassed, true);
    assert.equal(drifted.status, "FAILED");
    assert.ok(drifted.verification?.invalidatedAt);
    assert.equal(drifted.verification?.dimensions?.configuration.status, "UNKNOWN");
    assert.equal(drifted.verification?.runtime.some(row => row.name === "Injected test transport"), false);
    assert.equal(drifted.verification?.complete, false);
    assert.equal(fixture.writes.length, 0);
  });

  test("v1 export redacts secrets local paths unrelated values and declares integrity scope", async t => {
    const store = new Store(await directory(t)); await store.initialize();
    const engine = new Engine(store);
    const created = await engine.create();
    const record = await engine.wait(created.id);
    record.inventory!.settings.push({ id: "private-setting", name: "Private/ApiKey", value: "private-unrelated-value" });
    record.inventory!.roles[0]!.attributes.private = { password: "private-password", nested: { token: "private-attribute-token" } };
    record.sourceDirectory = "C:\\Users\\private-person\\source";
    record.target.sourcePath = record.sourceDirectory;
    record.scan!.sourceRoot = record.sourceDirectory;
    record.scan!.calls[0]!.url = "/_api/fixture_orders?$filter=private-filter-value";
    record.warnings.push("Authorization=private-auth https://user:private-url-secret@example.invalid/?access_token=private-query-secret C:\\Users\\private-person\\file.js");
    const report = evidenceFor(record);
    const serialized = JSON.stringify(report);
    for (const secret of ["private-unrelated-value", "private-password", "private-attribute-token", "private-person",
      "private-filter-value", "private-auth", "private-url-secret", "private-query-secret"]) assert.equal(serialized.includes(secret), false, secret);
    assert.equal(report.format, "power-pages-cockpit/v1");
    assert.equal(report.mission.exportEvidence?.schemaVersion, 1);
    assert.equal(report.mission.exportEvidence?.freshness, "RECORDED_ONLY");
    assert.match(report.mission.exportEvidence!.integrityScope, /not deployable/);
    assert.deepEqual(report.mission.exportEvidence?.missingDimensions, ["configuration", "provenance", "columnSecurity", "runtime", "signOff"]);
    const { integrity, ...content } = report;
    assert.equal(integrity.sha256, sha(JSON.stringify(content)));
    assert.equal(record.inventory!.settings.at(-1)!.value, "private-unrelated-value");
    assert.ok(missionSchema.safeParse(report.mission).success);
    const filename = join(store.directory, "redacted-report.json");
    await writeFile(filename, serialized);
    const result = await promisify(execFile)(process.execPath, ["cli.ts", "verify", filename], { cwd: resolve(".") });
    assert.match(result.stdout, /"integrity": "verified"/);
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
  const root = await mkdtemp(resolve(".yellow-cockpit-http-test-"));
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
  const root = await mkdtemp(resolve(".yellow-cockpit-reopen-"));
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
