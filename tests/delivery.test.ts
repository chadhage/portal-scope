import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inventory, scan, setFields } from "../fixtures/factory.ts";
import { makePlan } from "../cockpit/plan.ts";
import { targetInputSchema } from "../cockpit/types.ts";
import type { Mission, Target } from "../cockpit/types.ts";
import { assertHandoffApproval, assertHandoffSnapshot, assertManifest, createExternalManifest, createHandoffApproval, externalManifestSchema, reconcileExternal } from "../cockpit/delivery.ts";

function mission(): Mission {
  const inv = inventory(), source = scan(), now = new Date().toISOString();
  setFields(inv, "fixture_order", "*");
  const target: Target = { ...targetInputSchema.parse({ name: "Fixture delivery", environment: "uat",
    orgUrl: "https://test.crm.dynamics.com", siteUrl: inv.siteUrl, siteId: randomUUID() }),
    id: randomUUID(), createdAt: now };
  return { id: randomUUID(), mode: "live", status: "READY", phase: "approve", target,
    createdAt: now, updatedAt: now, events: [], inventory: inv, scan: source, resolutions: [],
    plan: makePlan(target, inv, source, []), applied: [], warnings: [], gitCommit: null };
}
test("settings-only manifest binds exact target values evidence and artifact without broad upload", () => {
  const record = mission(), manifest = createExternalManifest(record);
  assertManifest(manifest);
  assert.deepEqual(manifest.changes, record.plan!.changes);
  assert.equal(manifest.target.siteId, record.target.siteId);
  assert.ok(manifest.changes.every(row => !row.after.includes("*") && row.evidence.length));
  assert.equal(externalManifestSchema.safeParse({ ...manifest, permissions: [] }).success, false);
  assert.equal(externalManifestSchema.safeParse({ ...manifest, changes: [{ ...manifest.changes[0], after: "*" }] }).success, false);
  const first = manifest.changes[0]!;
  assert.equal(externalManifestSchema.safeParse({ ...manifest, changes: [first, first] }).success, false);
  assert.equal(externalManifestSchema.safeParse({ ...manifest, changes: [{ ...first, after: "fixture_name,fixture_name" }] }).success, false);
  assert.equal(externalManifestSchema.safeParse({ ...manifest, changes: [{ ...first, table: "fixture_other" }] }).success, false);
  assert.throws(() => assertManifest({ ...manifest, target: { ...manifest.target, siteId: "other" } }), /digest/);
  record.inventory!.settings[0]!.value = "changed";
  assert.throws(() => createExternalManifest(record), /stale/);
});

test("approval is short-lived exact-target plan artifact scoped and revocable", () => {
  const record = mission(), manifest = createExternalManifest(record);
  const now = new Date();
  const input = { target: manifest.target, planHash: manifest.planHash, artifactDigest: manifest.artifactDigest,
    confirmed: true as const, reviewer: "Fixture reviewer", note: "Reviewed the exact local handoff",
    expiresAt: new Date(now.getTime() + 60_000).toISOString() };
  const approval = createHandoffApproval(manifest, input, now);
  assertHandoffApproval(manifest, approval, now);
  assert.throws(() => createHandoffApproval(manifest, { ...input, target: { ...input.target, siteId: "wrong-site" } }, now), /exact target/);
  assert.throws(() => createHandoffApproval(manifest, { ...input, planHash: "a".repeat(64) }, now), /exact target/);
  assert.throws(() => createHandoffApproval(manifest, { ...input, artifactDigest: "a".repeat(64) }, now), /exact target/);
  assert.throws(() => createHandoffApproval(manifest, { ...input, expiresAt: now.toISOString() }, now), /expiry/);
  assert.throws(() => createHandoffApproval(manifest, { ...input, expiresAt: new Date(now.getTime() + 31 * 60_000).toISOString() }, now), /expiry/);
  assert.throws(() => assertHandoffApproval(manifest, approval, new Date(now.getTime() + 60_000)), /expired/);
  assert.throws(() => assertHandoffApproval(manifest, { ...approval, revokedAt: now.toISOString() }, now), /revoked/);
  record.target.environment = "prod";
  record.plan = makePlan(record.target, record.inventory!, record.scan!, []);
  const prodManifest = createExternalManifest(record);
  const prodInput = { ...input, target: prodManifest.target, planHash: prodManifest.planHash, artifactDigest: prodManifest.artifactDigest };
  assert.throws(() => createHandoffApproval(prodManifest, prodInput, now), /HANDOFF PROD/);
  const prodApproval = createHandoffApproval(prodManifest, { ...prodInput, productionConfirmation: `HANDOFF PROD ${record.target.siteId}` }, now);
  assert.equal(prodApproval.productionConfirmed, true);
});

test("handoff preflight rejects sibling settings views security and provenance drift", () => {
  const record = mission(), manifest = createExternalManifest(record);
  assertHandoffSnapshot(manifest, record.inventory!, record.scan!);
  const changed = () => structuredClone(record.inventory!);
  let inv = changed(); inv.settings[0]!.value += "drift";
  assert.throws(() => assertHandoffSnapshot(manifest, inv, record.scan!), /drifted/);
  inv = changed(); inv.tables[0]!.view = { id: "other", name: "Other", active: true, public: true, columns: ["name"] };
  assert.throws(() => assertHandoffSnapshot(manifest, inv, record.scan!), /drifted/);
  inv = changed(); inv.permissions[0]!.roleIds.push("unexpected-role");
  assert.throws(() => assertHandoffSnapshot(manifest, inv, record.scan!), /drifted/);
  inv = changed(); inv.columnSecurity = { contractVersion: 1, authorizationModel: "enhanced", status: "UNKNOWN",
    collectedAt: new Date().toISOString(), evidenceReferences: [], controls: [], reasons: ["New evidence"] };
  assert.throws(() => assertHandoffSnapshot(manifest, inv, record.scan!), /drifted/);
  const source = structuredClone(record.scan!); source.provenance = {
    contractVersion: 1, acquisition: "operator-local", status: "DECLARED", sourceHash: source.sourceHash,
    orgUrl: record.target.orgUrl, siteId: record.target.siteId, releaseId: "new-release",
    artifactHash: "a".repeat(64), buildId: "new-build", evidenceReferences: [], recordedAt: new Date().toISOString(),
  };
  assert.throws(() => assertHandoffSnapshot(manifest, record.inventory!, source), /drifted/);
});

test("external declaration never substitutes for matched partial conflicting or unknown read-back", () => {
  const record = mission(), manifest = createExternalManifest(record);
  const changes = [...manifest.changes, { ...manifest.changes[0]!, settingId: "second", name: "Webapi/other/fields", table: "other" }];
  const inv = structuredClone(record.inventory!);
  inv.settings.push({ id: "second", name: "Webapi/other/fields", value: "*" });
  assert.equal(reconcileExternal(changes).state, "UNKNOWN");
  assert.equal(reconcileExternal(changes, inv).state, "NOT_APPLIED");
  inv.settings.find(row => row.id === changes[0]!.settingId)!.value = changes[0]!.after;
  assert.equal(reconcileExternal(changes, inv).state, "PARTIAL");
  inv.settings.at(-1)!.value = changes[1]!.after;
  assert.equal(reconcileExternal(changes, inv).state, "CORROBORATED");
  inv.settings.at(-1)!.value = "unexpected";
  assert.equal(reconcileExternal(changes, inv).state, "CONFLICT");
  inv.errors.push("Collection denied");
  assert.equal(reconcileExternal(changes, inv).state, "UNKNOWN");
  inv.errors = []; inv.settings = [];
  assert.equal(reconcileExternal(changes, inv).state, "UNKNOWN");
});
