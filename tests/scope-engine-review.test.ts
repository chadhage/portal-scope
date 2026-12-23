import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import {
  assessmentView, computeScopeReview, environmentAssessmentRecordSchema, latestSnapshotId, NEWER_SNAPSHOT_BLOCKER,
  registeredAssessmentInput, revalidateSignOff,
} from "../cockpit/register.ts";
import type { AdministrativeInventoryRecord, RevalidationContext } from "../cockpit/register.ts";
import { DISCOVERY_SOURCE, SCOPE_CONTRACT_VERSION, SIGN_OFF_STATEMENT } from "../cockpit/scope-contract.ts";
import type { DiscoverySnapshot, ScopeSignOff } from "../cockpit/scope-contract.ts";
import type { Mission, Target } from "../cockpit/types.ts";

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORG = "https://uat.example.invalid";
const SITE = uuid(1000);
const OTHER = uuid(1001);

const admin: AdministrativeInventoryRecord = {
  id: uuid(1), receivedAt: "2026-12-12T00:00:00.000Z", independentVerification: "UNVERIFIED",
  manifest: {
    contractVersion: 1, orgUrl: ORG, environment: "uat", source: "other-administrative-source",
    capturedAt: "2026-12-12T00:00:00.000Z", evidenceReference: "synthetic:export",
    sites: [{ id: SITE, name: "One", dataModel: "standard" }],
  },
};
const snapshot = (id: string, sites = [SITE]): DiscoverySnapshot => ({
  contractVersion: SCOPE_CONTRACT_VERSION, id, capturedAt: "2026-12-12T01:00:00.000Z", orgUrl: ORG, environment: "uat",
  source: DISCOVERY_SOURCE, status: "complete",
  modelsQueried: [
    { dataModel: "standard", status: "read", recordsRead: sites.length, paginationComplete: true },
    { dataModel: "enhanced", status: "read", recordsRead: 0, paginationComplete: true },
  ],
  reasons: [], sites: sites.map(siteId => ({ id: siteId, name: "One", dataModel: "standard" as const })),
});
const target = (overrides: Partial<Target> = {}): Target => ({
  id: uuid(10), name: "One", orgUrl: ORG, environment: "uat", siteId: SITE, siteUrl: "https://one.example.invalid",
  dataModel: "standard", sourceMode: "local", sourcePath: "unused", credential: "azure-cli", monitorMinutes: 0,
  createdAt: "2026-12-12T00:00:00.000Z", ...overrides,
});
function mission(overrides: Partial<Mission> = {}): Mission {
  const inv = inventory();
  inv.siteId = SITE; inv.orgUrl = ORG; inv.environment = "uat"; inv.dataModel = "standard";
  return {
    id: uuid(20), mode: "live", target: target(), createdAt: "2026-12-12T02:00:00.000Z", updatedAt: "2026-12-12T02:05:00.000Z",
    status: "VERIFIED", inventory: inv, ...overrides,
  } as Mission;
}
const snap = snapshot(uuid(30));
const base = () => ({ administrative: admin, snapshot: snap, targets: [target()], missions: [mission()], dispositions: [], signOffs: [] });
const sign = (digest: string, snapshotId: string | undefined = snap.id): ScopeSignOff => ({
  contractVersion: SCOPE_CONTRACT_VERSION, id: uuid(40), administrativeInventoryId: admin.id,
  ...(snapshotId ? { discoverySnapshotId: snapshotId } : {}), approverName: "Synthetic", approverRole: "Administrator",
  statement: SIGN_OFF_STATEMENT, signedAt: "2026-12-12T03:00:00.000Z", scopeDigest: digest,
});

test("a failed or cancelled latest mission is never counted as collected even if it kept an inventory", () => {
  const healthy = computeScopeReview(base());
  assert.deepEqual(healthy.resolved.outcomes.map(row => row.status), ["collected"]);
  for (const status of ["FAILED", "CANCELLED"] as const) {
    const review = computeScopeReview({ ...base(), missions: [mission({ status, error: "Source download failed." })] });
    const [outcome] = review.resolved.outcomes;
    assert.equal(outcome!.status, "failed", status);
    if (status === "FAILED") assert.equal((outcome as { reason: string }).reason, "Source download failed.");
    assert.match((outcome as { reason: string }).reason, /\S/);
  }
  const input = registeredAssessmentInput(admin, [target()], [mission({ status: "FAILED", error: "boom" })], { snapshot: snap }).input;
  assert.deepEqual(input.outcomes.map(row => row.status), ["failed"]);
});

test("changing the declared data model of a registered target changes the digest even when the mission resolves it", () => {
  const standard = computeScopeReview(base());
  const auto = computeScopeReview({ ...base(), targets: [target({ dataModel: "auto" })] });
  assert.deepEqual(auto.resolved.registered.map(row => row.dataModel), ["standard"]);
  assert.notEqual(auto.digest, standard.digest);
  assert.equal(computeScopeReview(base()).digest, standard.digest);
});

test("a newer discovery snapshot blocks and stales sign-off and removes independence", () => {
  const current = computeScopeReview(base());
  assert.ok(current.readiness.ready && current.blockers.length === 0);
  const signed = sign(current.digest);
  const evidence = { ...base(), signOffs: [signed] };
  assert.equal(computeScopeReview(evidence).signOffCurrent, true);
  assert.equal(computeScopeReview({ ...evidence, latestSnapshotId: snap.id }).signOffCurrent, true);
  assert.equal(registeredAssessmentInput(admin, [target()], [mission()], { snapshot: snap, signOffs: [signed], latestSnapshotId: snap.id })
    .input.administrativeInventory!.provenance.independence, "independent");

  const newer = computeScopeReview({ ...evidence, latestSnapshotId: uuid(31) });
  assert.ok(newer.blockers.includes(NEWER_SNAPSHOT_BLOCKER));
  assert.equal(newer.signOffCurrent, false);
  assert.equal(newer.signOffState, "stale");
  assert.equal(computeScopeReview({ ...base(), latestSnapshotId: uuid(31) }).signOffState, "not-ready");

  const assessment = registeredAssessmentInput(admin, [target()], [mission()],
    { snapshot: snap, signOffs: [signed], latestSnapshotId: uuid(31) });
  assert.equal(assessment.signOffId, undefined);
  assert.equal(assessment.input.administrativeInventory!.provenance.independence, "declared");
  assert.equal(assessment.input.discovery.status, "incomplete");
  assert.match(assessment.input.discovery.reason!, /newer discovery snapshot exists/);
});

test("revalidation downgrades a signed assessment once a later snapshot exists", () => {
  const review = computeScopeReview(base());
  const signed = sign(review.digest);
  const record = environmentAssessmentRecordSchema.parse({
    id: uuid(50), createdAt: "2026-12-12T04:00:00.000Z", administrativeInventoryId: admin.id, discoverySnapshotId: snap.id,
    signOffId: signed.id, ...registeredAssessmentInput(admin, [target()], [mission()], { snapshot: snap, signOffs: [signed] }),
  });
  const context: RevalidationContext = {
    administrativeInventories: [admin], snapshots: [snap], dispositions: [], signOffs: [signed], targets: [target()], missions: [mission()],
  };
  assert.equal(revalidateSignOff(record, context).state, "signed");
  assert.equal(revalidateSignOff(record, { ...context, latestSnapshotId: snap.id }).state, "signed");
  assert.equal(revalidateSignOff(record, { ...context, latestSnapshotId: uuid(31) }).state, "stale");
});

test("a historical assessment states when its referenced collections have since changed or been superseded", () => {
  const original = mission();
  const record = environmentAssessmentRecordSchema.parse({
    id: uuid(50), createdAt: "2026-12-12T04:00:00.000Z", administrativeInventoryId: admin.id, discoverySnapshotId: snap.id,
    ...registeredAssessmentInput(admin, [target()], [original], { snapshot: snap }),
  });
  assert.equal(assessmentView(record, undefined, [original]).laterCollections.length, 0);
  assert.ok(!/have changed/.test(assessmentView(record, undefined, [original]).notice));
  const failedLater = { ...original, status: "FAILED", updatedAt: "2026-12-13T00:00:00.000Z" } as Mission;
  const newer = mission({ id: uuid(21), createdAt: "2026-12-14T00:00:00.000Z", updatedAt: "2026-12-14T00:00:00.000Z" });
  for (const missions of [[failedLater], [original, newer], []]) {
    const view = assessmentView(record, undefined, missions);
    assert.deepEqual(view.laterCollections, [original.id]);
    assert.match(view.notice, /have changed, failed, been removed or been superseded/);
    assert.equal(view.historicalSnapshot, true);
  }
});

test("equal creation instants never let a success mask a failure, whatever the read order", () => {
  const at = { createdAt: "2026-12-12T02:00:00.000Z", updatedAt: "2026-12-12T02:05:00.000Z" };
  const good = mission({ id: uuid(60), ...at });
  const failed = mission({ id: uuid(61), ...at, status: "FAILED", error: "Same-instant attempt failed." });
  const outcomeOf = (missions: Mission[]) => computeScopeReview({ ...base(), missions }).resolved.outcomes[0]!.status;
  assert.equal(outcomeOf([good, failed]), "failed");
  assert.equal(outcomeOf([failed, good]), "failed");
  const record = environmentAssessmentRecordSchema.parse({
    id: uuid(50), createdAt: "2026-12-12T04:00:00.000Z", administrativeInventoryId: admin.id, discoverySnapshotId: snap.id,
    ...registeredAssessmentInput(admin, [target()], [good], { snapshot: snap }),
  });
  assert.deepEqual(assessmentView(record, undefined, [good, failed]).laterCollections, [good.id]);
  assert.deepEqual(assessmentView(record, undefined, [failed, good]).laterCollections, [good.id]);
});

test("timestamps are ordered by instant, not by string, when fractional seconds differ", () => {
  const whole = mission({ id: uuid(62), createdAt: "2026-12-12T02:00:00Z", updatedAt: "2026-12-12T02:00:00Z", status: "FAILED", error: "Older attempt." });
  const later = mission({ id: uuid(63), createdAt: "2026-12-12T02:00:00.001Z", updatedAt: "2026-12-12T02:00:00.001Z" });
  const outcomeOf = (missions: Mission[]) => computeScopeReview({ ...base(), missions }).resolved.outcomes[0]!.status;
  assert.equal(outcomeOf([whole, later]), "collected");
  assert.equal(outcomeOf([later, whole]), "collected");
  const snapshotAt = (id: number, capturedAt: string): DiscoverySnapshot => ({ ...snapshot(uuid(id), [SITE]), capturedAt });
  const earliest = snapshotAt(72, "2026-12-12T03:00:00Z");
  const middle = snapshotAt(73, "2026-12-12T03:00:00.001Z");
  const newest = snapshotAt(74, "2026-12-12T03:00:01Z");
  assert.equal(latestSnapshotId([earliest, middle, newest], admin.manifest), newest.id);
  assert.equal(latestSnapshotId([newest, middle, earliest], admin.manifest), newest.id);
  assert.equal(latestSnapshotId([earliest, middle], admin.manifest), middle.id);
});

test("dispositions are scoped to the snapshot they were recorded against", () => {
  const d1 = snapshot(uuid(70), [SITE, OTHER]);
  const d2 = snapshot(uuid(71), [SITE, OTHER]);
  const record = (id: number, difference: "missing-from-registration" | "extra-to-administrative-list", snapshotId?: string) => ({
    contractVersion: SCOPE_CONTRACT_VERSION, id: uuid(id), sequence: id, administrativeInventoryId: admin.id,
    ...(snapshotId ? { discoverySnapshotId: snapshotId } : {}),
    disposition: {
      site: { id: OTHER, dataModel: "standard" as const }, difference, kind: "excluded" as const,
      reason: "Reviewed with the site administrator.", recordedBy: "operator", recordedAt: "2026-12-12T05:00:00.000Z",
    },
  });
  const dispositions = [record(81, "missing-from-registration", d1.id), record(82, "extra-to-administrative-list", d1.id)];
  const review = (snapshotValue: DiscoverySnapshot) => computeScopeReview({ ...base(), snapshot: snapshotValue, dispositions });
  const bound = review(d1);
  assert.ok(bound.readiness.ready);
  assert.equal(bound.effectiveDispositions.length, 2);
  assert.deepEqual(bound.otherSnapshotDispositions, []);
  const moved = review(d2);
  assert.ok(!moved.readiness.ready);
  assert.deepEqual(moved.effectiveDispositions, []);
  assert.deepEqual(moved.otherSnapshotDispositions.map(row => row.id).sort(), [uuid(81), uuid(82)]);
  assert.notEqual(moved.digest, bound.digest);
  // A newer decision on the new snapshot is evaluated independently of the older snapshot's records.
  const both = computeScopeReview({
    ...base(), snapshot: d2, dispositions: [...dispositions, record(83, "missing-from-registration", d2.id), record(84, "extra-to-administrative-list", d2.id)],
  });
  assert.ok(both.readiness.ready);
  assert.deepEqual(both.effectiveDispositions.map(row => row.sequence), [83, 84]);
  // Records without a snapshot only apply to a review with none bound.
  const none = record(85, "missing-from-registration");
  none.disposition.site = { id: SITE, dataModel: "standard" };
  assert.deepEqual(computeScopeReview({ ...base(), snapshot: undefined, targets: [], missions: [], dispositions: [none] })
    .effectiveDispositions.map(row => row.sequence), [85]);
  assert.deepEqual(computeScopeReview({ ...base(), targets: [], missions: [], dispositions: [none] }).effectiveDispositions, []);
});

test("unassessedSites lists registered sites that have no collected inventory", () => {
  assert.deepEqual(computeScopeReview(base()).unassessedSites, []);
  const failed = computeScopeReview({ ...base(), missions: [mission({ status: "FAILED", error: "Denied." })] });
  assert.deepEqual(failed.unassessedSites, [{ site: { id: SITE, dataModel: "standard" }, reason: "Denied." }]);
  const never = computeScopeReview({ ...base(), missions: [] });
  assert.equal(never.unassessedSites.length, 1);
  assert.deepEqual(never.unassessedSites[0]!.site, { id: SITE, dataModel: "standard" });
  assert.match(never.unassessedSites[0]!.reason, /no finished collection/);
});
