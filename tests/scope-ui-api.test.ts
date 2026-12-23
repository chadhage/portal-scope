import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { inventory } from "../fixtures/factory.ts";
import { startCockpit } from "../cockpit/server.ts";
import type { DiscoveryResult } from "../cockpit/collect.ts";
import { SIGN_OFF_STATEMENT, discoverySnapshotSchema, dispositionRecordSchema, scopeSignOffSchema } from "../cockpit/scope-contract.ts";
import { targetInputSchema } from "../cockpit/types.ts";
import type { Mission, Target } from "../cockpit/types.ts";
import {
  administrativeAssessmentSchema, administrativeRecordSchema, administrativeRecordsSchema, discoverySnapshotsSchema,
  dispositionRequestSchema, dispositionsSchema, scopeReviewSchema, signOffsSchema,
} from "../cockpit/ui/scope-api.ts";

const ORG = "https://scope.crm.dynamics.com";
type Model = "standard" | "enhanced";
interface Site { id: string; dataModel: Model }
const site = (dataModel: Model = "enhanced"): Site => ({ id: randomUUID(), dataModel });
const siteUrl = (value: Site): string => `https://site-${value.id.slice(0, 8)}.powerappsportals.com`;

function discovery(sites: Site[]): DiscoveryResult {
  const modelsQueried = (["standard", "enhanced"] as const).map(dataModel => ({
    dataModel, status: "read" as const, recordsRead: sites.filter(value => value.dataModel === dataModel).length, paginationComplete: true,
  }));
  return { sites: sites.map(value => ({ id: value.id, name: `Synthetic ${value.id.slice(0, 4)}`, dataModel: value.dataModel, siteUrl: siteUrl(value) })),
    modelsQueried, reasons: [], status: "complete" };
}

async function harness(run: (api: Api) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(resolve(".portalscope-scope-ui-api-"));
  let next: DiscoveryResult = discovery([]);
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [], discover: async () => next });
  const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
  const call: Api["call"] = async (method, path, value) => {
    const response = await fetch(`${cockpit.origin}${path}`, { method, headers, ...(value !== undefined ? { body: JSON.stringify(value) } : {}) });
    return { status: response.status, body: await response.json() };
  };
  const api: Api = {
    call,
    setDiscovery: value => { next = value; },
    async register(value) {
      const target: Target = { ...targetInputSchema.parse({ name: `Target ${value.id.slice(0, 4)}`, orgUrl: ORG, environment: "uat",
        siteId: value.id, siteUrl: siteUrl(value), dataModel: value.dataModel, sourceMode: "local", sourcePath: directory }),
      id: randomUUID(), createdAt: new Date().toISOString() };
      await cockpit.store.saveTarget(target);
      const data = inventory();
      Object.assign(data, { orgUrl: ORG, siteUrl: siteUrl(value), siteId: value.id, dataModel: value.dataModel });
      const mission: Mission = { id: randomUUID(), target, mode: "live", status: "READY", phase: "collect",
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), events: [], resolutions: [], applied: [],
        warnings: [], gitCommit: null, inventory: data };
      await cockpit.store.saveMission(mission);
    },
  };
  try { await run(api); } finally { await cockpit.close(); await rm(directory, { recursive: true, force: true }); }
}
interface Api {
  call(method: string, path: string, value?: unknown): Promise<{ status: number; body: any }>;
  setDiscovery(value: DiscoveryResult): void;
  register(value: Site): Promise<void>;
}

const manifest = (sites: Site[]) => ({
  contractVersion: 1, orgUrl: ORG, environment: "uat", source: "power-platform-admin-center", capturedAt: new Date().toISOString(),
  evidenceReference: "Synthetic administrative fixture, not tenant evidence",
  sites: sites.map(value => ({ id: value.id, name: `Synthetic ${value.id.slice(0, 4)}`, dataModel: value.dataModel })),
});
const dispositionBody = (inventoryId: string, snapshotId: string, value: Site, kind: string, extra: object = {}) => ({
  administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId,
  disposition: { site: value, difference: "missing-from-registration", kind, reason: "Synthetic reason for this decision.", recordedBy: "Synthetic Approver", ...extra },
});
const signOffBody = (inventoryId: string, snapshotId: string, expectedDigest: string) => ({
  administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId, expectedDigest,
  approverName: "Synthetic Approver", approverRole: "Synthetic Role", statement: SIGN_OFF_STATEMENT,
});
const reviewPath = (inventoryId: string, snapshotId: string) =>
  `/api/scope-review?administrativeInventoryId=${inventoryId}&discoverySnapshotId=${snapshotId}`;

async function seed(api: Api, sites: Site[], registered: Site[]) {
  const created = await api.call("POST", "/api/administrative-inventories", manifest(sites));
  assert.equal(created.status, 201);
  const record = administrativeRecordSchema.parse(created.body);
  api.setDiscovery(discovery(sites));
  const snap = await api.call("POST", "/api/discovery-snapshots", { orgUrl: ORG, credential: "azure-cli", environment: "uat" });
  assert.equal(snap.status, 201);
  const snapshot = discoverySnapshotSchema.parse(snap.body);
  for (const value of registered) await api.register(value);
  return { inventoryId: record.id, snapshotId: snapshot.id };
}

test("UI schemas parse administrative inventory create and list responses", async () => {
  await harness(async api => {
    const sites = [site(), site("standard")];
    const created = await api.call("POST", "/api/administrative-inventories", manifest(sites));
    assert.equal(created.status, 201);
    const record = administrativeRecordSchema.parse(created.body);
    assert.equal(record.manifest.sites.length, 2);
    const listed = administrativeRecordsSchema.parse((await api.call("GET", "/api/administrative-inventories")).body);
    assert.deepEqual(listed.records.map(row => row.id), [record.id]);
    assert.equal(administrativeRecordSchema.safeParse({ ...created.body, independentVerification: "VERIFIED" }).success, false);
    assert.equal(administrativeRecordSchema.safeParse({ ...created.body, extra: 1 }).success, false);
  });
});

test("UI schemas parse discovery snapshot create and list responses", async () => {
  await harness(async api => {
    const { snapshotId } = await seed(api, [site()], []);
    const listed = discoverySnapshotsSchema.parse((await api.call("GET", "/api/discovery-snapshots")).body);
    assert.deepEqual(listed.records.map(row => row.id), [snapshotId]);
    assert.equal(discoverySnapshotsSchema.safeParse({ records: [{ id: snapshotId }], notice: "x" }).success, false);
    assert.equal(discoverySnapshotsSchema.safeParse({ records: [] }).success, false);
  });
});

test("scope review parses with unresolved differences and rejects malformed states", async () => {
  await harness(async api => {
    const [kept, pending] = [site(), site()];
    const { inventoryId, snapshotId } = await seed(api, [kept, pending], [kept]);
    const response = await api.call("GET", reviewPath(inventoryId, snapshotId));
    assert.equal(response.status, 200);
    const review = scopeReviewSchema.parse(response.body);
    assert.equal(review.signOffState, "not-ready");
    assert.equal(review.readiness.ready, false);
    assert.ok(review.differences.some(row => row.site.id === pending.id && row.difference === "missing-from-registration"));
    assert.equal(scopeReviewSchema.safeParse({ ...response.body, signOffState: "approved" }).success, false);
    assert.equal(scopeReviewSchema.safeParse({ ...response.body, readiness: { ready: false } }).success, false);
    assert.equal(scopeReviewSchema.safeParse({ ...response.body, differences: [{ site: pending, difference: "bogus" }] }).success, false);
    const { digest, ...noDigest } = response.body;
    assert.ok(digest);
    assert.equal(scopeReviewSchema.safeParse(noDigest).success, false);
  });
});

test("dispositions, ready review, sign-off and stale review round-trip through the UI schemas", async () => {
  await harness(async api => {
    const [kept, pending] = [site(), site("standard")];
    const { inventoryId, snapshotId } = await seed(api, [kept, pending], [kept]);

    const posted = await api.call("POST", "/api/scope-dispositions", dispositionBody(inventoryId, snapshotId, pending, "inaccessible"));
    assert.equal(posted.status, 201);
    assert.ok(dispositionRecordSchema.parse(posted.body));
    const dispositions = dispositionsSchema.parse((await api.call("GET", `/api/scope-dispositions?administrativeInventoryId=${inventoryId}`)).body);
    assert.equal(dispositions.records.length, 1);

    const ready = scopeReviewSchema.parse((await api.call("GET", reviewPath(inventoryId, snapshotId))).body);
    assert.equal(ready.signOffState, "ready");
    assert.equal(ready.readiness.ready, true);
    assert.equal(ready.effectiveDispositions.length, 1);

    const signedResponse = await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, ready.digest));
    assert.equal(signedResponse.status, 201);
    const signOff = scopeSignOffSchema.parse(signedResponse.body);
    assert.equal(signOff.scopeDigest, ready.digest);
    const signOffs = signOffsSchema.parse((await api.call("GET", `/api/scope-signoffs?administrativeInventoryId=${inventoryId}`)).body);
    assert.equal(signOffs.records.length, 1);
    const signed = scopeReviewSchema.parse((await api.call("GET", reviewPath(inventoryId, snapshotId))).body);
    assert.equal(signed.signOffState, "signed");
    assert.equal(signed.latestSignOff?.id, signOff.id);

    await api.call("POST", "/api/scope-dispositions", dispositionBody(inventoryId, snapshotId, pending, "excluded"));
    const stale = scopeReviewSchema.parse((await api.call("GET", reviewPath(inventoryId, snapshotId))).body);
    assert.equal(stale.signOffState, "stale");
    assert.equal(stale.signOffs.length, 1);
  });
});

test("environment assessments parse as none, signed and stale scope sign-off", async () => {
  await harness(async api => {
    const [kept, hidden] = [site(), site("standard")];
    const { inventoryId, snapshotId } = await seed(api, [kept, hidden], [kept]);
    await api.call("POST", "/api/scope-dispositions", dispositionBody(inventoryId, snapshotId, hidden, "inaccessible"));
    const ids = { administrativeInventoryId: inventoryId, discoverySnapshotId: snapshotId };

    const unsigned = await api.call("POST", "/api/environment-assessments", ids);
    assert.equal(unsigned.status, 201);
    assert.equal(administrativeAssessmentSchema.parse(unsigned.body).scopeSignOff?.state, "none");

    const digest = scopeReviewSchema.parse((await api.call("GET", reviewPath(inventoryId, snapshotId))).body).digest;
    assert.equal((await api.call("POST", "/api/scope-signoffs", signOffBody(inventoryId, snapshotId, digest))).status, 201);
    const signed = await api.call("POST", "/api/environment-assessments", ids);
    const parsedSigned = administrativeAssessmentSchema.parse(signed.body);
    assert.equal(parsedSigned.scopeSignOff?.state, "signed");
    assert.equal(parsedSigned.assessment.authoritative, false);

    await api.register(site());
    const listed = await api.call("GET", "/api/environment-assessments");
    assert.equal(listed.status, 200);
    const rows = (listed.body.records as unknown[]).map(row => administrativeAssessmentSchema.parse(row));
    const byId = new Map(rows.map(row => [row.id, row]));
    assert.equal(byId.get(unsigned.body.id)?.scopeSignOff?.state, "none");
    assert.equal(byId.get(signed.body.id)?.scopeSignOff?.state, "stale");
    assert.equal(administrativeAssessmentSchema.safeParse({ ...signed.body, scopeSignOff: { state: "approved" } }).success, false);
    assert.equal(administrativeAssessmentSchema.safeParse({ ...signed.body, assessment: { ...signed.body.assessment, authoritative: true } }).success, false);
  });
});

test("dispositionRequestSchema accepts what the server accepts and rejects what it rejects", async () => {
  await harness(async api => {
    const [kept, pending] = [site(), site()];
    const { inventoryId, snapshotId } = await seed(api, [kept, pending], [kept]);
    const good = dispositionBody(inventoryId, snapshotId, pending, "inaccessible");
    assert.equal(dispositionRequestSchema.safeParse(good).success, true);
    assert.equal((await api.call("POST", "/api/scope-dispositions", good)).status, 201);
    const withDuplicate = dispositionBody(inventoryId, snapshotId, pending, "duplicate", { duplicateOf: kept });
    assert.equal(dispositionRequestSchema.safeParse(withDuplicate).success, true);

    const bad = [
      dispositionBody(inventoryId, snapshotId, pending, "inaccessible", { recordedAt: "2020-01-01T00:00:00.000Z" }),
      dispositionBody(inventoryId, snapshotId, pending, "inaccessible", { reason: "too short" }),
      dispositionBody(inventoryId, snapshotId, pending, "inaccessible", { unknownKey: true }),
    ];
    for (const body of bad) {
      assert.equal(dispositionRequestSchema.safeParse(body).success, false);
      assert.equal((await api.call("POST", "/api/scope-dispositions", body)).status, 422);
    }
  });
});
