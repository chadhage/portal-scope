import { test } from "node:test";
import assert from "node:assert/strict";
import { reconcileAdministrativeInventory } from "../cockpit/environment.ts";
import type { EnvironmentAssessmentInput, InventoryReconciliation, SiteIdentity } from "../cockpit/environment.ts";
import type { AdministrativeInventoryRecord } from "../cockpit/register.ts";
import {
  buildScopeDigestPayload, denominatorDisposition, describeSignOffState, effectiveDispositions, evaluateSignOffReadiness,
  findOrphanedDispositions, isSignOffCurrent, latestDispositions, scopeDifferences,
} from "../cockpit/scope-readiness.ts";
import type { ScopeDigestArgs } from "../cockpit/scope-readiness.ts";
import {
  ALLOWED_DISPOSITIONS, DIFFERENCE_KINDS, DISPOSITION_KINDS, SCOPE_CONTRACT_VERSION, SIGN_OFF_STATEMENT, siteKeyOf,
} from "../cockpit/scope-contract.ts";
import { scopeDigest, sha256Hex } from "../cockpit/scope-digest.ts";
import type {
  DifferenceKind, DiscoverySnapshot, DispositionKind, DispositionRecord, ScopeDifference, ScopeSignOff, SiteDisposition,
  SiteKey,
} from "../cockpit/scope-contract.ts";

const identity = (id: string, dataModel: SiteIdentity["dataModel"] = "standard"): SiteIdentity => ({ id, name: id, dataModel });
const key = (id: string, dataModel: SiteKey["dataModel"] = "standard"): SiteKey => ({ id, dataModel });
const diff = (id: string, difference: DifferenceKind, dataModel: SiteKey["dataModel"] = "standard"): ScopeDifference =>
  ({ site: key(id, dataModel), difference });
const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const INVENTORY_ID = uuid(900);

const noReconciliation = {
  duplicateAdministrativeSites: [], duplicateDiscoveredSites: [], duplicateRegisteredSites: [], hostnameDifferences: [], excluded: [],
};

function disposition(
  id: string, difference: DifferenceKind, kind: DispositionKind, overrides: Partial<SiteDisposition> = {},
): SiteDisposition {
  return {
    site: key(id), difference, kind, reason: "Reviewed with the site administrator.", recordedBy: "reviewer@example.invalid",
    recordedAt: "2026-12-12T10:00:00.000Z",
    ...(kind === "duplicate" ? { duplicateOf: key("other") } : {}),
    ...overrides,
  };
}
const rec = (value: SiteDisposition, sequence: number, inventoryId = INVENTORY_ID): DispositionRecord =>
  ({ contractVersion: SCOPE_CONTRACT_VERSION, id: uuid(sequence), sequence, administrativeInventoryId: inventoryId, disposition: value });

test("compares administrative, discovery and registered sites three ways", () => {
  const result = scopeDifferences({
    administrative: [identity("a"), identity("b"), identity("e")],
    discovery: [identity("B"), identity("c"), identity("e")],
    registered: [identity("a"), identity("b"), identity("d"), identity("b", "enhanced")],
    reconciliation: {
      duplicateAdministrativeSites: [identity("x")], duplicateDiscoveredSites: [identity("X"), identity("y")],
      duplicateRegisteredSites: [identity("Y"), identity("z")],
      hostnameDifferences: [identity("e")], excluded: [identity("a"), identity("f")],
    },
  });
  assert.deepEqual(result, [
    diff("e", "missing-from-registration"), diff("c", "missing-from-registration"),
    diff("a", "missing-from-discovery"),
    diff("c", "extra-to-administrative-list"), diff("d", "extra-to-administrative-list"),
    diff("b", "extra-to-administrative-list", "enhanced"),
    diff("x", "duplicate-identity"), diff("y", "duplicate-identity"), diff("z", "duplicate-identity"),
    diff("e", "hostname-difference"),
    diff("a", "excluded-outcome"), diff("f", "excluded-outcome"),
  ]);
});

test("missing-from-discovery needs a discovery list, even an empty one", () => {
  const base = { administrative: [identity("a")], registered: [identity("a")], reconciliation: noReconciliation };
  assert.deepEqual(scopeDifferences(base), []);
  assert.deepEqual(scopeDifferences({ ...base, discovery: [] }), [diff("a", "missing-from-discovery")]);
  assert.deepEqual(scopeDifferences({ ...base, discovery: [identity("A")] }), []);
  assert.deepEqual(scopeDifferences({ administrative: [identity("a")], registered: [], reconciliation: noReconciliation }),
    [diff("a", "missing-from-registration")]);
});

test("derives differences from a real reconciliation", () => {
  const discovered = [identity("two"), identity("three")];
  const input: EnvironmentAssessmentInput = {
    environment: "uat", orgUrl: "https://uat.example.invalid", discovery: { status: "complete", sites: discovered },
    outcomes: [{ siteId: "three", dataModel: "standard", status: "excluded", reason: "Synthetic exclusion." }],
    administrativeInventory: {
      environment: "uat", orgUrl: "https://uat.example.invalid", status: "complete",
      sites: [identity("one"), identity("two"), identity("two")],
      provenance: {
        source: "synthetic export", recordedAt: "2026-12-12T00:00:00.000Z", evidenceReferences: ["synthetic:export"],
        independence: "independent",
      },
    },
  };
  const reconciliation: InventoryReconciliation = reconcileAdministrativeInventory(input);
  const result = scopeDifferences({
    administrative: input.administrativeInventory!.sites, discovery: discovered, registered: [identity("two")], reconciliation,
  });
  assert.deepEqual(result.map(row => [row.site.id, row.difference]), [
    ["one", "missing-from-registration"], ["three", "missing-from-registration"], ["one", "missing-from-discovery"],
    ["three", "extra-to-administrative-list"], ["two", "duplicate-identity"], ["three", "excluded-outcome"],
  ]);
});

test("the highest sequence supersedes regardless of timestamps or array order", () => {
  const other = uuid(901);
  const records = [
    rec(disposition("a", "missing-from-registration", "excluded", { recordedAt: "2026-12-12T09:00:00.000Z" }), 2),
    rec(disposition("a", "missing-from-registration", "inaccessible", { recordedAt: "2026-12-12T12:00:00.000Z" }), 1),
    rec(disposition("A", "excluded-outcome", "excluded"), 4),
    rec(disposition("a", "missing-from-registration", "register-and-collect"), 3),
    rec(disposition("a", "missing-from-registration", "excluded"), 5, other),
  ];
  const result = latestDispositions(records, INVENTORY_ID);
  assert.deepEqual(result.map(row => [row.sequence, row.disposition.difference, row.disposition.kind]), [
    [3, "missing-from-registration", "register-and-collect"], [4, "excluded-outcome", "excluded"],
  ]);
  assert.deepEqual(latestDispositions(records.slice(0, 2), INVENTORY_ID).map(row => row.disposition.kind), ["excluded"]);
  assert.deepEqual(latestDispositions([], INVENTORY_ID), []);
});

test("effective and orphaned dispositions partition the latest records", () => {
  const differences = [diff("a", "missing-from-registration")];
  const records = [
    rec(disposition("a", "missing-from-registration", "inaccessible"), 1),
    rec(disposition("a", "missing-from-registration", "excluded"), 2),
    rec(disposition("gone", "missing-from-registration", "excluded"), 3),
    rec(disposition("a", "hostname-difference", "hostname-accepted"), 4),
  ];
  assert.deepEqual(effectiveDispositions(differences, records).map(row => row.sequence), [2]);
  assert.deepEqual(findOrphanedDispositions(differences, records).map(row => row.sequence), [3, 4]);
  assert.deepEqual(effectiveDispositions([], records), []);
});

for (const difference of DIFFERENCE_KINDS) {
  test(`only a resolving allowed disposition resolves ${difference}`, () => {
    const differences = [diff("a", difference)];
    for (const kind of DISPOSITION_KINDS) {
      // A duplicate disposition must name a different known site, so give it one that is itself resolved.
      const withOther = kind === "duplicate";
      const scope = withOther ? [...differences, diff("other", "hostname-difference")] : differences;
      const extra = withOther ? [rec(disposition("other", "hostname-difference", "hostname-accepted"), 2)] : [];
      const result = evaluateSignOffReadiness(scope, [rec(disposition("a", difference, kind), 1), ...extra]);
      const allowed = ALLOWED_DISPOSITIONS[difference].includes(kind);
      assert.equal(result.ready, allowed && kind !== "register-and-collect", `${difference} / ${kind}`);
      if (!result.ready) {
        assert.deepEqual(result.unresolved, differences);
        assert.equal(result.reasons.length, 1);
        assert.match(result.reasons[0]!, allowed ? /register-and-collect/ : /not valid for this difference/);
      }
    }
  });
}

test("reports every difference without a disposition with a specific sentence", () => {
  const differences = [diff("a", "missing-from-discovery"), diff("b", "hostname-difference", "enhanced")];
  const result = evaluateSignOffReadiness(differences, []);
  assert.ok(!result.ready);
  assert.deepEqual(result.unresolved, differences);
  assert.deepEqual(result.reasons, [
    'Site "a" (standard data model) is on the administrative list but was not found by the discovery snapshot and has no recorded disposition.',
    'Site "b" (enhanced data model) has a website hostname that differs between the administrative list and discovery and has no recorded disposition.',
  ]);
});

test("a site with several differences needs a disposition for each", () => {
  const differences = [diff("a", "missing-from-registration"), diff("a", "extra-to-administrative-list")];
  const result = evaluateSignOffReadiness(differences, [rec(disposition("a", "missing-from-registration", "inaccessible"), 1)]);
  assert.ok(!result.ready);
  assert.deepEqual(result.unresolved, [diff("a", "extra-to-administrative-list")]);
  const both = evaluateSignOffReadiness(differences, [
    rec(disposition("a", "missing-from-registration", "inaccessible"), 1),
    rec(disposition("a", "extra-to-administrative-list", "extra-confirmed"), 2),
  ]);
  assert.ok(both.ready);
});

test("register-and-collect is a pending action and never resolves a difference", () => {
  const result = evaluateSignOffReadiness([diff("a", "missing-from-registration")],
    [rec(disposition("a", "missing-from-registration", "register-and-collect"), 1)]);
  assert.ok(!result.ready);
  assert.match(result.reasons[0]!, /pending action and does not resolve/);
});

test("a later disposition supersedes an earlier one when evaluating", () => {
  const differences = [diff("a", "missing-from-registration")];
  const pending = rec(disposition("a", "missing-from-registration", "register-and-collect"), 2);
  const resolved = rec(disposition("a", "missing-from-registration", "inaccessible"), 1);
  assert.ok(!evaluateSignOffReadiness(differences, [resolved, pending]).ready);
  assert.ok(evaluateSignOffReadiness(differences, [pending, { ...resolved, sequence: 3 }]).ready);
});

test("a disposition needs a reason and an author to resolve", () => {
  const differences = [diff("a", "extra-to-administrative-list")];
  for (const overrides of [{ reason: "too short" }, { recordedBy: "  " }]) {
    const result = evaluateSignOffReadiness(differences,
      [rec(disposition("a", "extra-to-administrative-list", "extra-confirmed", overrides), 1)]);
    assert.ok(!result.ready);
    assert.match(result.reasons[0]!, /lacks a reason of at least 10 characters or a recording author/);
  }
});

test("duplicate dispositions must name a site that is part of the current differences", () => {
  const differences = [diff("a", "duplicate-identity"), diff("b", "missing-from-registration")];
  const resolving = [rec(disposition("b", "missing-from-registration", "excluded"), 1)];
  const duplicateOf = (target: SiteKey) =>
    [...resolving, rec(disposition("a", "duplicate-identity", "duplicate", { duplicateOf: target }), 2)];
  assert.ok(evaluateSignOffReadiness(differences, duplicateOf(key("B"))).ready);

  const missingTarget = evaluateSignOffReadiness(differences, duplicateOf(key("zzz")));
  assert.ok(!missingTarget.ready);
  assert.match(missingTarget.reasons[0]!, /duplicate of "zzz" \(standard data model\), which is not among the current scope differences/);
  assert.deepEqual(missingTarget.unresolved, [diff("a", "duplicate-identity")]);
  assert.ok(!evaluateSignOffReadiness(differences, duplicateOf(key("b", "enhanced"))).ready);

  const noTarget = disposition("a", "duplicate-identity", "duplicate");
  delete noTarget.duplicateOf;
  const unnamed = evaluateSignOffReadiness(differences, [...resolving, rec(noTarget, 2)]);
  assert.ok(!unnamed.ready);
  assert.match(unnamed.reasons[0]!, /does not name the site it duplicates/);

  const self = evaluateSignOffReadiness(differences, duplicateOf(key("A")));
  assert.ok(!self.ready);
  assert.match(self.reasons[0]!, /names the site itself/);
  assert.deepEqual(self.unresolved, [diff("a", "duplicate-identity")]);
});

test("orphaned dispositions are counted but do not block readiness", () => {
  const differences = [diff("a", "missing-from-registration")];
  const records = [
    rec(disposition("a", "missing-from-registration", "inaccessible"), 1),
    rec(disposition("gone", "missing-from-registration", "excluded"), 2),
    rec(disposition("a", "hostname-difference", "hostname-accepted"), 3),
  ];
  assert.deepEqual(evaluateSignOffReadiness(differences, records), { ready: true, differences, orphaned: 2 });
  assert.equal(evaluateSignOffReadiness(differences, records.slice(0, 1)).orphaned, 0);
  const blocked = evaluateSignOffReadiness(differences, records.slice(1));
  assert.ok(!blocked.ready);
  assert.equal(blocked.orphaned, 2);
  assert.equal(blocked.reasons.length, 1);
});

test("zero differences are ready only for a matched reconciliation", () => {
  assert.deepEqual(evaluateSignOffReadiness([], []), { ready: true, differences: [], orphaned: 0 });
  assert.deepEqual(evaluateSignOffReadiness([], [], { status: "matched", reasons: [] }), { ready: true, differences: [], orphaned: 0 });
  const unknown = evaluateSignOffReadiness([], [], {
    status: "unknown", reasons: ["Empty administrative or discovered site sets do not establish completeness."],
  });
  assert.ok(!unknown.ready);
  assert.match(unknown.reasons[0]!, /unknown.*Empty administrative or discovered site sets/);
  const resolved = evaluateSignOffReadiness([diff("a", "extra-to-administrative-list")],
    [rec(disposition("a", "extra-to-administrative-list", "extra-confirmed"), 1)], { status: "mismatch", reasons: [] });
  assert.ok(resolved.ready);
  assert.deepEqual(resolved.differences, [diff("a", "extra-to-administrative-list")]);
});

test("duplicate input differences are evaluated once", () => {
  const result = evaluateSignOffReadiness([diff("a", "hostname-difference"), diff("A", "hostname-difference")], []);
  assert.ok(!result.ready);
  assert.equal(result.reasons.length, 1);
  assert.equal(result.differences.length, 1);
});

const adminRecord: AdministrativeInventoryRecord = {
  id: INVENTORY_ID, receivedAt: "2026-12-12T00:00:00.000Z", independentVerification: "UNVERIFIED",
  manifest: {
    contractVersion: 1, orgUrl: "https://uat.example.invalid", environment: "uat", source: "other-administrative-source",
    capturedAt: "2026-12-12T00:00:00.000Z", evidenceReference: "synthetic:export",
    sites: [{ id: uuid(1000), name: "One", dataModel: "standard" }, { id: uuid(1001), name: "Two", dataModel: "enhanced" }],
  },
};
const snapshot: DiscoverySnapshot = {
  contractVersion: SCOPE_CONTRACT_VERSION, id: uuid(910), capturedAt: "2026-12-12T01:00:00.000Z",
  orgUrl: "https://uat.example.invalid", environment: "uat", source: "portalscope-read-only-discovery", status: "complete",
  modelsQueried: [
    { dataModel: "standard", status: "read", recordsRead: 1, paginationComplete: true },
    { dataModel: "enhanced", status: "read", recordsRead: 0, paginationComplete: true },
  ],
  reasons: [], sites: [{ id: uuid(1000), name: "One", dataModel: "standard" }],
};
const targets = [
  { id: uuid(1100), siteId: uuid(1000), dataModel: "auto" as const },
  { id: uuid(1101), siteId: uuid(1001), dataModel: "enhanced" as const },
];
const digestArgs = (
  differences: readonly ScopeDifference[], dispositions: readonly DispositionRecord[], overrides: Partial<ScopeDigestArgs> = {},
): ScopeDigestArgs => ({
  orgUrl: "https://uat.example.invalid", environment: "uat", administrativeInventory: adminRecord,
  discoverySnapshot: snapshot, registeredTargets: targets, differences, dispositions, ...overrides,
});

test("builds a typed digest payload that omits absent optional parts", () => {
  const duplicate = rec(disposition("a", "duplicate-identity", "duplicate", { duplicateOf: key("b") }), 7);
  const differences = [diff("a", "duplicate-identity"), diff("b", "missing-from-registration")];
  const payload = buildScopeDigestPayload(digestArgs(differences,
    [duplicate, rec(disposition("b", "missing-from-registration", "excluded"), 8)]));
  assert.equal(payload.contractVersion, SCOPE_CONTRACT_VERSION);
  assert.deepEqual(payload.administrativeInventory, { id: INVENTORY_ID, manifestDigest: sha256Hex(adminRecord.manifest) });
  assert.deepEqual(payload.discoverySnapshot, { id: snapshot.id, digest: sha256Hex(snapshot) });
  assert.deepEqual(payload.registeredTargets, [
    { targetId: uuid(1100), siteId: uuid(1000), dataModel: "auto", resolvedDataModel: null },
    { targetId: uuid(1101), siteId: uuid(1001), dataModel: "enhanced", resolvedDataModel: null },
  ]);
  assert.deepEqual(payload.differences, differences);
  assert.deepEqual(payload.dispositions, [
    { id: uuid(7), sequence: 7, site: key("a"), difference: "duplicate-identity", kind: "duplicate", duplicateOf: key("b") },
    { id: uuid(8), sequence: 8, site: key("b"), difference: "missing-from-registration", kind: "excluded" },
  ]);
  assert.ok(!("duplicateOf" in payload.dispositions[1]!));
  const { discoverySnapshot: _omitted, ...withoutSnapshot } = digestArgs(differences, []);
  const bare = buildScopeDigestPayload(withoutSnapshot);
  assert.ok(!("discoverySnapshot" in bare));
  assert.notEqual(scopeDigest(payload), scopeDigest(bare));
});

test("changing a disposition and changing it back yields a different digest", () => {
  const differences = [diff("a", "missing-from-registration")];
  const first = rec(disposition("a", "missing-from-registration", "inaccessible"), 1);
  const changed = rec(disposition("a", "missing-from-registration", "excluded"), 2);
  const reverted = rec(disposition("a", "missing-from-registration", "inaccessible"), 3);
  const digestOf = (records: DispositionRecord[]): string =>
    scopeDigest(buildScopeDigestPayload(digestArgs(differences, effectiveDispositions(differences, records))));
  const original = digestOf([first]);
  const middle = digestOf([first, changed]);
  const back = digestOf([first, changed, reverted]);
  assert.equal(new Set([original, middle, back]).size, 3);
  assert.equal(digestOf([first]), original);
});

test("reordering inputs does not change the digest, and orphaned or superseded records are excluded", () => {
  const differences = [diff("a", "missing-from-registration"), diff("b", "extra-to-administrative-list")];
  const records = [
    rec(disposition("a", "missing-from-registration", "inaccessible"), 1),
    rec(disposition("b", "extra-to-administrative-list", "extra-confirmed"), 2),
  ];
  const digestOf = (all: DispositionRecord[], registeredTargets = targets, current = differences): string =>
    scopeDigest(buildScopeDigestPayload(digestArgs(current, effectiveDispositions(current, all), { registeredTargets })));
  const expected = digestOf(records);
  assert.equal(digestOf([...records].reverse(), [...targets].reverse(), [...differences].reverse()), expected);
  const superseding = rec(disposition("a", "missing-from-registration", "excluded"), 3);
  const orphan = rec(disposition("gone", "missing-from-registration", "excluded"), 4);
  assert.notEqual(digestOf([...records, superseding]), expected);
  assert.equal(digestOf([...records, orphan]), expected);
  assert.notEqual(digestOf(records, targets.slice(0, 1)), expected);
});

test("a newly appearing difference changes the digest even without a disposition change", () => {
  const differences = [diff("a", "missing-from-registration")];
  const records = [rec(disposition("a", "missing-from-registration", "inaccessible"), 1)];
  const digestOf = (current: ScopeDifference[]): string =>
    scopeDigest(buildScopeDigestPayload(digestArgs(current, effectiveDispositions(differences, records))));
  const original = digestOf(differences);
  const withHostname = digestOf([...differences, diff("a", "hostname-difference")]);
  assert.notEqual(withHostname, original);
  assert.equal(digestOf([diff("a", "hostname-difference"), ...differences]), withHostname);
});

function signOff(digest: string): ScopeSignOff {
  return {
    contractVersion: SCOPE_CONTRACT_VERSION, id: uuid(920), administrativeInventoryId: INVENTORY_ID,
    approverName: "Synthetic Approver", approverRole: "Power Platform administrator", statement: SIGN_OFF_STATEMENT,
    signedAt: "2026-12-12T11:00:00.000Z", scopeDigest: digest,
  };
}

test("a sign-off goes stale when the scope digest changes", () => {
  const differences = [diff("a", "extra-to-administrative-list")];
  const first = [rec(disposition("a", "extra-to-administrative-list", "extra-confirmed"), 1)];
  const digest = scopeDigest(buildScopeDigestPayload(digestArgs(differences, effectiveDispositions(differences, first))));
  const changed = scopeDigest(buildScopeDigestPayload(digestArgs(differences, effectiveDispositions(differences,
    [...first, rec(disposition("a", "extra-to-administrative-list", "excluded"), 2)]))));
  assert.notEqual(digest, changed);

  const approved = signOff(digest);
  const ready = evaluateSignOffReadiness([], []);
  const blocked = evaluateSignOffReadiness([diff("a", "hostname-difference")], []);
  assert.ok(isSignOffCurrent(approved, digest));
  assert.ok(!isSignOffCurrent(approved, changed));
  assert.equal(describeSignOffState(undefined, undefined, undefined), "none");
  assert.equal(describeSignOffState(blocked, undefined, digest), "not-ready");
  assert.equal(describeSignOffState(ready, undefined, digest), "ready");
  assert.equal(describeSignOffState(ready, approved, digest), "signed");
  assert.equal(describeSignOffState(ready, approved, changed), "stale");
  assert.equal(describeSignOffState(blocked, approved, changed), "stale");
  assert.equal(describeSignOffState(undefined, approved, undefined), "stale");
});

test("inaccessible and excluded sites stay unassessed and are never wildcard-absent", () => {
  const differences = [
    diff("down", "missing-from-registration"), diff("Skipped", "extra-to-administrative-list"),
    diff("gone", "excluded-outcome", "enhanced"), diff("pending", "missing-from-registration"),
    diff("kept", "extra-to-administrative-list"), diff("host", "hostname-difference"),
    diff("bad", "missing-from-registration"), diff("down", "excluded-outcome"), diff("unseen", "missing-from-discovery"),
  ];
  const records = [
    rec(disposition("down", "missing-from-registration", "inaccessible"), 1),
    rec(disposition("Skipped", "extra-to-administrative-list", "excluded"), 2),
    rec({ ...disposition("gone", "excluded-outcome", "excluded"), site: key("gone", "enhanced") }, 3),
    rec(disposition("pending", "missing-from-registration", "register-and-collect"), 4),
    rec(disposition("kept", "extra-to-administrative-list", "extra-confirmed"), 5),
    rec(disposition("host", "hostname-difference", "hostname-accepted"), 6),
    rec(disposition("bad", "missing-from-registration", "inaccessible", { reason: "short" }), 7),
    rec(disposition("orphan", "missing-from-registration", "inaccessible"), 8),
    rec(disposition("down", "excluded-outcome", "inaccessible"), 9),
    rec(disposition("unseen", "missing-from-discovery", "inaccessible"), 10),
  ];
  assert.deepEqual(denominatorDisposition(differences, records), [
    siteKeyOf(key("down")), siteKeyOf(key("gone", "enhanced")), siteKeyOf(key("skipped")), siteKeyOf(key("unseen")),
  ].sort());
  assert.deepEqual(denominatorDisposition(differences, []), []);
  const superseded = [...records, rec(disposition("down", "missing-from-registration", "register-and-collect"), 11)];
  assert.ok(!denominatorDisposition(differences, superseded).includes(siteKeyOf(key("down"))));
});
