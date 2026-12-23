import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { inventory } from "../fixtures/factory.ts";
import { startCockpit } from "../cockpit/server.ts";
import type { DiscoveryResult } from "../cockpit/collect.ts";
import { assessmentView, environmentAssessmentRecordSchema } from "../cockpit/register.ts";
import type { AdministrativeInventoryRecord } from "../cockpit/register.ts";
import { SIGN_OFF_STATEMENT } from "../cockpit/scope-contract.ts";
import { targetInputSchema } from "../cockpit/types.ts";
import type { Mission, Target } from "../cockpit/types.ts";

const ORG = "https://scope.crm.dynamics.com";
type Model = "standard" | "enhanced";
interface Fixture { id: string; dataModel: Model }
const fixture = (dataModel: Model = "enhanced"): Fixture => ({ id: randomUUID(), dataModel });
const siteUrl = (site: Fixture): string => `https://site-${site.id.slice(0, 8)}.powerappsportals.com`;

function discovery(sites: Fixture[], status: DiscoveryResult["status"] = "complete"): DiscoveryResult {
  const modelsQueried = (["standard", "enhanced"] as const).map(dataModel => ({
    dataModel, status: "read" as const, recordsRead: sites.filter(site => site.dataModel === dataModel).length, paginationComplete: true,
  }));
  return { sites: sites.map(site => ({ id: site.id, name: `Synthetic ${site.id.slice(0, 4)}`, dataModel: site.dataModel, siteUrl: siteUrl(site) })),
    modelsQueried, reasons: status === "complete" ? [] : ["Synthetic partial discovery."], status };
}

async function harness(run: (api: Api) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(resolve(".portalscope-scope-api-"));
  let next: DiscoveryResult | Error = discovery([]);
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [],
    discover: async () => { if (next instanceof Error) throw next; return next; } });
  const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
  const call = async (method: string, path: string, value?: unknown) => {
    const response = await fetch(`${cockpit.origin}${path}`, { method, headers, ...(value !== undefined ? { body: JSON.stringify(value) } : {}) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const api: Api = {
    directory, store: cockpit.store, call, raw: (path, init) => fetch(`${cockpit.origin}${path}`, { ...init, headers }),
    setDiscovery: value => { next = value; },
    async admin(sites) {
      const record: AdministrativeInventoryRecord = { id: randomUUID(), receivedAt: new Date().toISOString(), independentVerification: "UNVERIFIED",
        manifest: { contractVersion: 1, orgUrl: ORG, environment: "uat", source: "power-platform-admin-center",
          capturedAt: new Date().toISOString(), evidenceReference: "Synthetic administrative fixture, not tenant evidence",
          sites: sites.map(site => ({ id: site.id, name: `Synthetic ${site.id.slice(0, 4)}`, dataModel: site.dataModel })) } };
      await cockpit.store.saveAdministrativeInventory(record);
      return record.id;
    },
    async snapshot() {
      const created = await call("POST", "/api/discovery-snapshots", { orgUrl: ORG, credential: "azure-cli", environment: "uat" });
      assert.equal(created.status, 201);
      return created.body.id as string;
    },
    async register(site, collected = true) {
      const target: Target = { ...targetInputSchema.parse({ name: `Target ${site.id.slice(0, 4)}`, orgUrl: ORG, environment: "uat",
        siteId: site.id, siteUrl: siteUrl(site), dataModel: site.dataModel, sourceMode: "local", sourcePath: directory }),
      id: randomUUID(), createdAt: new Date().toISOString() };
      await cockpit.store.saveTarget(target);
      if (collected) {
        const value = inventory();
        Object.assign(value, { orgUrl: ORG, siteUrl: siteUrl(site), siteId: site.id, dataModel: site.dataModel });
        const mission: Mission = { id: randomUUID(), target, mode: "live", status: "READY", phase: "collect",
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), events: [], resolutions: [], applied: [],
          warnings: [], gitCommit: null, inventory: value };
        await cockpit.store.saveMission(mission);
      }
      return target;
    },
    close: async () => { await cockpit.close(); await rm(directory, { recursive: true, force: true }); },
  };
  try { await run(api); } finally { await api.close(); }
}
interface Api {
  directory: string;
  store: import("../cockpit/store.ts").Store;
  call(method: string, path: string, value?: unknown): Promise<{ status: number; body: Record<string, any> }>;
  raw(path: string, init: RequestInit & { duplex?: "half" }): Promise<Response>;
  setDiscovery(value: DiscoveryResult | Error): void;
  admin(sites: Fixture[]): Promise<string>;
  snapshot(): Promise<string>;
  register(site: Fixture, collected?: boolean): Promise<Target>;
  close(): Promise<void>;
}
const review = (api: Api, inventoryId: string, snapshotId?: string) =>
  api.call("GET", `/api/scope-review?administrativeInventoryId=${inventoryId}${snapshotId ? `&discoverySnapshotId=${snapshotId}` : ""}`);
const signOffBody = (inventoryId: string, snapshotId?: string, expectedDigest?: string) => ({
  administrativeInventoryId: inventoryId, ...(snapshotId ? { discoverySnapshotId: snapshotId } : {}),
  approverName: "Synthetic Approver", approverRole: "Synthetic Role", statement: SIGN_OFF_STATEMENT,
  ...(expectedDigest ? { expectedDigest } : {}),
});
// Signs the digest of the review as currently displayed, like the UI does.
const signOff = async (api: Api, inventoryId: string, snapshotId?: string, extra: object = {}) => {
  const shown = await review(api, inventoryId, snapshotId);
  return api.call("POST", "/api/scope-signoffs", { ...signOffBody(inventoryId, snapshotId, shown.body.digest), ...extra });
};
const dispositionBody = (inventoryId: string, site: Fixture, difference: string, kind: string, extra: object = {}) => ({
  administrativeInventoryId: inventoryId,
  disposition: { site, difference, kind, reason: "Synthetic reason for this decision.", recordedBy: "Synthetic Approver", ...extra },
});

test("discovery snapshots are derived server-side and never accept client status or sites", async () => {
  await harness(async api => {
    const [a, b] = [fixture(), fixture("standard")];
    api.setDiscovery(discovery([a], "incomplete"));
    const body = { orgUrl: `${ORG}/`, credential: "azure-cli", environment: "uat" };
    for (const forged of [{ status: "complete" }, { sites: [] }]) {
      assert.equal((await api.call("POST", "/api/discovery-snapshots", { ...body, ...forged })).status, 422);
    }
    const created = await api.call("POST", "/api/discovery-snapshots", body);
    assert.equal(created.status, 201);
    assert.equal(created.body.status, "incomplete");
    assert.equal(created.body.orgUrl, ORG);
    assert.equal(created.body.sites.length, 1);
    assert.equal(JSON.stringify(created.body).includes("credential"), false);
    api.setDiscovery(discovery([a, b]));
    await api.call("POST", "/api/discovery-snapshots", { ...body, environment: "dev" });
    assert.equal((await api.call("GET", "/api/discovery-snapshots")).body.records.length, 2);
    const filtered = await api.call("GET", `/api/discovery-snapshots?orgUrl=${encodeURIComponent(ORG)}&environment=uat`);
    assert.deepEqual(filtered.body.records.map((row: { id: string }) => row.id), [created.body.id]);
  });
});

test("scope review reconciles the administrative list, discovery snapshot and registered targets", async () => {
  await harness(async api => {
    const matched = fixture(), unregistered = fixture(), adminOnly = fixture(), discoveredOnly = fixture(), registeredOnly = fixture(), unresolved = fixture();
    const inventoryId = await api.admin([matched, unregistered, adminOnly, unresolved]);
    api.setDiscovery(discovery([matched, unregistered, discoveredOnly, unresolved]));
    const snapshotId = await api.snapshot();
    await api.register(matched);
    await api.register(registeredOnly);
    await api.store.saveTarget({ ...targetInputSchema.parse({ name: "Unresolved", orgUrl: ORG, environment: "uat", siteId: unresolved.id,
      siteUrl: siteUrl(unresolved), dataModel: "auto", sourceMode: "local", sourcePath: api.directory }), id: randomUUID(), createdAt: new Date().toISOString() });
    const result = await review(api, inventoryId, snapshotId);
    assert.equal(result.status, 200);
    const has = (site: Fixture, difference: string) =>
      result.body.differences.some((row: any) => row.site.id === site.id && row.difference === difference);
    assert.ok(has(unregistered, "missing-from-registration"));
    assert.ok(has(adminOnly, "missing-from-discovery"));
    assert.ok(has(adminOnly, "missing-from-registration"));
    assert.ok(has(discoveredOnly, "extra-to-administrative-list"));
    assert.ok(has(registeredOnly, "extra-to-administrative-list"));
    assert.ok(has(unresolved, "missing-from-registration"));
    assert.equal(has(matched, "missing-from-registration"), false);
    assert.equal(result.body.unresolvedTargets.length, 1);
    assert.equal(result.body.readiness.ready, false);
    assert.ok(result.body.blockers.length > 0);
    assert.equal(result.body.signOffState, "not-ready");
    assert.match(result.body.notice, /self-declared/);
    assert.equal((await signOff(api, inventoryId, snapshotId)).status, 409);
    assert.equal((await review(api, randomUUID())).status, 404);
  });
});

test("dispositions must match a current difference and sign-off becomes stale when evidence changes", async () => {
  await harness(async api => {
    const [kept, pending] = [fixture(), fixture()];
    const inventoryId = await api.admin([kept, pending]);
    api.setDiscovery(discovery([kept, pending]));
    const snapshotId = await api.snapshot();
    await api.register(kept);
    const post = (value: unknown) => api.call("POST", "/api/scope-dispositions", { ...(value as object), discoverySnapshotId: snapshotId });
    assert.equal((await post(dispositionBody(inventoryId, kept, "missing-from-registration", "inaccessible"))).status, 422);
    assert.equal((await post(dispositionBody(inventoryId, pending, "missing-from-registration", "extra-confirmed"))).status, 422);
    const forged = dispositionBody(inventoryId, pending, "missing-from-registration", "inaccessible", { recordedAt: "2020-01-01T00:00:00.000Z" });
    assert.equal((await post(forged)).status, 422);
    assert.equal((await post(dispositionBody(inventoryId, pending, "missing-from-registration", "inaccessible", { duplicateOf: kept }))).status, 422);
    assert.equal((await signOff(api, inventoryId, snapshotId)).status, 409);
    assert.equal((await signOff(api, inventoryId, snapshotId, { statement: "I agree." })).status, 422);
    const pendingOnly = await post(dispositionBody(inventoryId, pending, "missing-from-registration", "register-and-collect"));
    assert.equal(pendingOnly.status, 201);
    assert.equal((await signOff(api, inventoryId, snapshotId)).status, 409);
    const accepted = await post(dispositionBody(inventoryId, pending, "missing-from-registration", "inaccessible"));
    assert.equal(accepted.status, 201);
    assert.notEqual(accepted.body.disposition.recordedAt, "2020-01-01T00:00:00.000Z");
    assert.equal((await api.call("GET", `/api/scope-dispositions?administrativeInventoryId=${inventoryId}`)).body.records.length, 2);
    const ready = await review(api, inventoryId, snapshotId);
    assert.equal(ready.body.readiness.ready, true);
    assert.deepEqual(ready.body.unassessedSiteKeys.length, 1);
    const signed = await signOff(api, inventoryId, snapshotId);
    assert.equal(signed.status, 201);
    assert.equal(signed.body.scopeDigest, ready.body.digest);
    assert.equal((await review(api, inventoryId, snapshotId)).body.signOffState, "signed");
    assert.equal((await api.call("GET", `/api/scope-signoffs?administrativeInventoryId=${inventoryId}`)).body.records.length, 1);

    await post(dispositionBody(inventoryId, pending, "missing-from-registration", "excluded"));
    const changed = await review(api, inventoryId, snapshotId);
    assert.notEqual(changed.body.digest, signed.body.scopeDigest);
    assert.equal(changed.body.signOffState, "stale");
    const resigned = await signOff(api, inventoryId, snapshotId);
    assert.equal(resigned.status, 201);
    assert.equal((await review(api, inventoryId, snapshotId)).body.signOffState, "signed");
    await api.register(pending);
    const registered = await review(api, inventoryId, snapshotId);
    assert.notEqual(registered.body.digest, resigned.body.scopeDigest);
    assert.equal(registered.body.signOffState, "stale");
    assert.equal(registered.body.orphaned, 1);
    const compared = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId });
    assert.equal(compared.status, 201);
    assert.equal(compared.body.scopeSignOff.state, "stale");
    assert.equal(compared.body.input.administrativeInventory.provenance.independence, "declared");
  });
});

test("a current sign-off grants independence but an inaccessible site keeps wildcard absence unestablished", async () => {
  await harness(async api => {
    const [kept, hidden] = [fixture(), fixture("standard")];
    const inventoryId = await api.admin([kept, hidden]);
    api.setDiscovery(discovery([kept, hidden]));
    const snapshotId = await api.snapshot();
    await api.register(kept);
    assert.equal((await api.call("POST", "/api/scope-dispositions", { ...dispositionBody(inventoryId, hidden, "missing-from-registration", "inaccessible"),
      discoverySnapshotId: snapshotId })).status, 201);
    const unsigned = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId });
    assert.equal(unsigned.status, 201);
    assert.equal(unsigned.body.scopeSignOff.state, "none");
    assert.equal(unsigned.body.input.administrativeInventory.provenance.independence, "declared");
    assert.equal((await signOff(api, inventoryId, snapshotId)).status, 201);
    const signed = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId });
    assert.equal(signed.status, 201);
    assert.equal(signed.body.input.administrativeInventory.provenance.independence, "independent");
    assert.equal(signed.body.scopeSignOff.state, "signed");
    assert.equal(signed.body.assessment.authoritative, false);
    assert.notEqual(signed.body.assessment.wildcardStatus, "absent");
    const withoutSnapshot = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId });
    assert.equal(withoutSnapshot.body.input.administrativeInventory.provenance.independence, "declared");
    assert.equal(withoutSnapshot.body.signOffId, undefined);
  });
});

test("a fully matched, fully collected three-way scope with a current sign-off establishes wildcard absence until it goes stale", async () => {
  await harness(async api => {
    const sites = [fixture("standard"), fixture("enhanced")];
    const inventoryId = await api.admin(sites);
    api.setDiscovery(discovery(sites));
    const snapshotId = await api.snapshot();
    for (const site of sites) await api.register(site);
    const ready = await review(api, inventoryId, snapshotId);
    assert.equal(ready.body.readiness.ready, true);
    assert.equal(ready.body.differences.length, 0);
    assert.equal((await signOff(api, inventoryId, snapshotId)).status, 201);
    const created = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId });
    assert.equal(created.status, 201);
    assert.equal(created.body.assessment.wildcardStatus, "absent");
    assert.equal(created.body.assessment.status, "complete");
    assert.equal(created.body.assessment.authoritative, false);

    await api.register(fixture(), false);
    const listed = await api.call("GET", "/api/environment-assessments");
    const view = listed.body.records.find((row: { id: string }) => row.id === created.body.id);
    assert.equal(view.scopeSignOff.state, "stale");
    assert.notEqual(view.assessment.wildcardStatus, "absent");
    assert.notEqual(view.assessment.status, "complete");
    assert.match(view.notice, /stale/);

    const stored = (await api.store.environmentAssessments()).find(row => row.id === created.body.id)!;
    const offline = assessmentView(stored);
    assert.equal(offline.scopeSignOff.state, "stale");
    assert.notEqual(offline.assessment.wildcardStatus, "absent");
    const { discoverySnapshotId, signOffId, ...legacy } = stored;
    assert.ok(discoverySnapshotId && signOffId);
    const parsed = environmentAssessmentRecordSchema.parse(legacy);
    assert.equal(parsed.signOffId, undefined);
    assert.equal(assessmentView(parsed).scopeSignOff.state, "none");
  });
});

test("sign-off requires the digest of the reviewed scope and rejects a scope that changed since the review", async () => {
  await harness(async api => {
    const site = fixture();
    const inventoryId = await api.admin([site]);
    api.setDiscovery(discovery([site]));
    const snapshotId = await api.snapshot();
    await api.register(site);
    const seen = (await review(api, inventoryId, snapshotId)).body.digest as string;
    const { expectedDigest: _omitted, ...missing } = signOffBody(inventoryId, snapshotId, seen);
    assert.equal((await api.call("POST", "/api/scope-signoffs", missing)).status, 422);
    assert.equal((await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, "abc"))).status, 422);
    assert.equal((await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, "0".repeat(64)))).status, 409);

    await api.register(fixture(), false);
    const stale = await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, seen));
    assert.equal(stale.status, 409);
    assert.match(stale.body.error ?? JSON.stringify(stale.body), /scope changed since this review was loaded; reload and review again/);
    assert.equal((await api.store.scopeSignOffs()).length, 0);
  });
});

test("reviewedAssessmentId must come from the same inventory and the snapshot bound by the sign-off", async () => {
  await harness(async api => {
    const site = fixture();
    const inventoryId = await api.admin([site]);
    const otherInventoryId = await api.admin([site]);
    api.setDiscovery(discovery([site]));
    const snapshotId = await api.snapshot();
    await api.register(site);
    const create = async (id: string, snapshot?: string) => (await api.call("POST", "/api/environment-assessments",
      { administrativeInventoryId: id, ...(snapshot ? { discoverySnapshotId: snapshot } : {}) })).body.id as string;
    const unbound = await create(inventoryId);
    const foreign = await create(otherInventoryId, snapshotId);
    const bound = await create(inventoryId, snapshotId);
    for (const reviewedAssessmentId of [unbound, foreign, randomUUID()]) {
      assert.equal((await signOff(api, inventoryId, snapshotId, { reviewedAssessmentId })).status, 422);
    }
    assert.equal((await signOff(api, inventoryId, undefined, { reviewedAssessmentId: bound })).status, 422);
    assert.equal((await signOff(api, inventoryId, snapshotId, { reviewedAssessmentId: bound })).status, 201);
  });
});

test("a newer discovery snapshot blocks and stales a sign-off bound to the older snapshot", async () => {
  await harness(async api => {
    const site = fixture();
    const inventoryId = await api.admin([site]);
    api.setDiscovery(discovery([site]));
    const first = await api.snapshot();
    await api.register(site);
    assert.equal((await signOff(api, inventoryId, first)).status, 201);
    assert.equal((await review(api, inventoryId, first)).body.signOffState, "signed");
    const created = await api.call("POST", "/api/environment-assessments", { administrativeInventoryId: inventoryId, discoverySnapshotId: first });
    assert.equal(created.body.scopeSignOff.state, "signed");

    await new Promise(done => setTimeout(done, 5));
    const second = await api.snapshot();
    const stale = await review(api, inventoryId, first);
    assert.equal(stale.body.signOffState, "stale");
    assert.ok(stale.body.blockers.some((row: string) => /newer discovery snapshot/.test(row)));
    assert.equal((await signOff(api, inventoryId, first)).status, 409);
    const listed = (await api.call("GET", "/api/environment-assessments")).body.records.find((row: { id: string }) => row.id === created.body.id);
    assert.equal(listed.scopeSignOff.state, "stale");
    assert.notEqual((await review(api, inventoryId, second)).body.signOffState, "stale");
    assert.equal((await signOff(api, inventoryId, second)).status, 201);
  });
});

test("a disposition is stamped with the bound snapshot and stops being effective for a newer snapshot", async () => {
  await harness(async api => {
    const kept = fixture();
    const missing = fixture();
    const inventoryId = await api.admin([kept, missing]);
    api.setDiscovery(discovery([kept]));
    const first = await api.snapshot();
    await api.register(kept);
    const recorded = await api.call("POST", "/api/scope-dispositions", {
      ...dispositionBody(inventoryId, missing, "missing-from-discovery", "excluded"), discoverySnapshotId: first });
    assert.equal(recorded.status, 201);
    assert.equal(recorded.body.discoverySnapshotId, first);
    const before = await review(api, inventoryId, first);
    assert.equal(before.body.effectiveDispositions.length, 1);
    assert.equal(before.body.otherSnapshotDispositions.length, 0);

    await new Promise(done => setTimeout(done, 5));
    const second = await api.snapshot();
    const after = await review(api, inventoryId, second);
    assert.equal(after.body.effectiveDispositions.length, 0);
    assert.equal(after.body.otherSnapshotDispositions.length, 1);
    assert.notEqual(after.body.digest, before.body.digest);
  });
});

test("a 10,000-site administrative list imports above the default body cap while an oversized body is rejected", async () => {
  await harness(async api => {
    const name = (index: number) => `Synthetic administrative site ${index} ${"x".repeat(120)}`;
    const sites = Array.from({ length: 10000 }, (_, index) => ({ id: randomUUID(), name: name(index), dataModel: "enhanced" as Model }));
    const manifest = (list: unknown[]) => ({ contractVersion: 1, orgUrl: ORG, environment: "uat", source: "power-platform-admin-center",
      capturedAt: new Date().toISOString(), evidenceReference: "Synthetic administrative fixture, not tenant evidence", sites: list });
    assert.ok(JSON.stringify(manifest(sites)).length > 1024 * 1024);
    const imported = await api.call("POST", "/api/administrative-inventories", manifest(sites));
    assert.equal(imported.status, 201);
    assert.equal(imported.body.manifest.sites.length, 10000);
    const oversized = await api.call("POST", "/api/administrative-inventories", manifest([{ id: randomUUID(), name: "x".repeat(9 * 1024 * 1024), dataModel: "enhanced" }]));
    assert.equal(oversized.status, 413);
  });
});

test("discovery with neither website model readable is a 422 while other failures stay 500", async () => {
  await harness(async api => {
    const body = { orgUrl: ORG, credential: "azure-cli", environment: "uat" };
    api.setDiscovery(new Error("Website discovery is unavailable: neither website model has readable metadata."));
    const unreadable = await api.call("POST", "/api/discovery-snapshots", body);
    assert.equal(unreadable.status, 422);
    assert.match(unreadable.body.error, /Neither adx_website nor mspp_website could be read/);
    api.setDiscovery(new Error("Dataverse exploded."));
    assert.equal((await api.call("POST", "/api/discovery-snapshots", body)).status, 500);
    assert.equal((await api.store.discoverySnapshots()).length, 0);
  });
});

test("a duplicate disposition must name another site that has a current difference", async () => {
  await harness(async api => {
    const [kept, dup, other] = [fixture(), fixture(), fixture()];
    const inventoryId = await api.admin([kept, dup, dup, other]);
    api.setDiscovery(discovery([kept, dup, other]));
    const snapshotId = await api.snapshot();
    await api.register(kept);
    const duplicate = (site: Fixture, duplicateOf: Fixture) => api.call("POST", "/api/scope-dispositions",
      { ...dispositionBody(inventoryId, site, "duplicate-identity", "duplicate", { duplicateOf }), discoverySnapshotId: snapshotId });
    assert.equal((await duplicate(dup, dup)).status, 422);
    assert.equal((await duplicate(dup, kept)).status, 422);
    assert.equal((await duplicate(dup, other)).status, 201);
  });
});

test("an oversized chunked upload without content-length is answered 413 and does not hang the connection", async () => {
  await harness(async api => {
    const chunk = Buffer.alloc(256 * 1024, "x");
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 12) return controller.close();
        sent += 1;
        controller.enqueue(sent === 1 ? Buffer.from(`{"padding":"${chunk.toString()}`) : chunk);
      },
    });
    const response = await api.raw("/api/targets", { method: "POST", body: stream, duplex: "half" });
    assert.equal(response.status, 413);
    assert.match((await response.json() as { error: string }).error, /exceeds 1 MB/);
    assert.equal((await api.call("GET", "/api/instance")).status, 200);
  });
});

test("concurrent sign-off and disposition requests never persist a sign-off for evidence it did not review", async () => {
  await harness(async api => {
    const [kept, hidden] = [fixture(), fixture("standard")];
    const inventoryId = await api.admin([kept, hidden]);
    api.setDiscovery(discovery([kept, hidden]));
    const snapshotId = await api.snapshot();
    await api.register(kept);
    const dispose = (kind: string) => api.call("POST", "/api/scope-dispositions",
      { ...dispositionBody(inventoryId, hidden, "missing-from-registration", kind), discoverySnapshotId: snapshotId });
    assert.equal((await dispose("inaccessible")).status, 201);
    const seen = (await review(api, inventoryId, snapshotId)).body.digest as string;
    const [, signed] = await Promise.all([dispose("excluded"),
      api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, seen))]);
    const after = await review(api, inventoryId, snapshotId);
    assert.notEqual(after.body.digest, seen);
    // Whichever request the mutex ran first, a persisted sign-off is for the reviewed digest only and is stale now.
    if (signed.status === 201) {
      assert.equal(signed.body.scopeDigest, seen);
      assert.equal(after.body.signOffState, "stale");
    } else {
      assert.equal(signed.status, 409);
      assert.equal((await api.store.scopeSignOffs()).length, 0);
    }
    // Whenever the disposition committed first, the pre-disposition digest is rejected.
    if (signed.status === 409) {
      const late = await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, seen));
      assert.equal(late.status, 409);
      assert.match(late.body.error, /scope changed since this review was loaded/);
    }
  });
});

test("hosted mode exposes none of the scope, snapshot, disposition or sign-off routes", async () => {
  const source = await readFile(resolve("cockpit", "hosted-api.ts"), "utf8");
  assert.doesNotMatch(source, /discovery-snapshots|scope-review|scope-dispositions|scope-signoffs/);
  assert.match(source, /\/api\\\/hosted\\\/\(\?:state\|missions/);
});
