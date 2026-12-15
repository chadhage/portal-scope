import { test } from "node:test";
import assert from "node:assert/strict";
import { assessColumnSecurity, columnSecurityCollectionOutcome, securityHash } from "../cockpit/security.ts";
import { assessEnvironment, parseEnvironmentAssessmentInput } from "../cockpit/environment.ts";
import { inventory } from "../fixtures/factory.ts";

const collectedAt = "2026-12-12T00:00:00.000Z";

test("legacy and uncollected column controls remain explicitly unknown", () => {
  assert.equal(assessColumnSecurity().status, "UNKNOWN");
  assert.equal(assessColumnSecurity().reportedStatus, "MISSING");
  const snapshot = columnSecurityCollectionOutcome({ outcome: "not-collected", collectedAt });
  assert.equal(snapshot.authorizationModel, "unknown");
  assert.equal(assessColumnSecurity(snapshot).collectionStatus, "unknown");
  assert.equal(assessColumnSecurity(snapshot).status, "UNKNOWN");
});

test("known-empty denied and unsupported collection outcomes are distinguishable without attestation", () => {
  const empty = columnSecurityCollectionOutcome({
    outcome: "collected", collectedAt, authorizationModel: "power-pages", evidenceReferences: ["synthetic:empty-export"],
  });
  assert.equal(assessColumnSecurity(empty).collectionStatus, "reported-empty");
  assert.equal(assessColumnSecurity(empty).status, "UNVERIFIED");
  assert.equal(assessColumnSecurity(columnSecurityCollectionOutcome({ outcome: "denied", collectedAt })).collectionStatus, "denied");
  assert.equal(assessColumnSecurity(columnSecurityCollectionOutcome({ outcome: "unsupported", collectedAt })).collectionStatus, "unsupported");
  assert.throws(() => columnSecurityCollectionOutcome({ outcome: "collected", collectedAt }), /evidence references/);
  assert.throws(() => columnSecurityCollectionOutcome({
    outcome: "denied", collectedAt, controls: [{ id: "one", table: "account", column: "name", roleIds: [], privileges: ["read"] }],
  }), /Uncollected column controls/);
});

test("imported column PASS stays unverified and survives environment intake serialization", () => {
  const inv = inventory();
  inv.columnSecurity = {
    ...columnSecurityCollectionOutcome({
      outcome: "collected", collectedAt, authorizationModel: "enhanced", evidenceReferences: ["synthetic:declaration"],
    }), status: "PASS",
  };
  const parsed = parseEnvironmentAssessmentInput({
    environment: inv.environment, orgUrl: inv.orgUrl,
    discovery: { status: "complete", sites: [{ id: inv.siteId, name: "synthetic", dataModel: inv.dataModel }] },
    outcomes: [{ siteId: inv.siteId, dataModel: inv.dataModel, status: "collected", inventory: inv }],
  });
  const security = assessEnvironment(parsed).sites[0]!.columnSecurity;
  assert.equal(security.status, "UNVERIFIED");
  assert.equal(security.reportedStatus, "PASS");
  assert.equal(security.authorizationModel, "enhanced");
  assert.equal(inv.dataModel, "standard");
  assert.equal(security.independentlyAttested, false);
  assert.match(security.reasons.join(), /not independent/);
});

function securedInventory() {
  const inv = inventory();
  inv.roles.push({ id: "second-role", name: "Second", attributes: { ordered: ["first", "second"] } });
  inv.permissions[0]!.roleIds.push("second-role");
  inv.permissions.push({ ...structuredClone(inv.permissions[0]!), id: "second-permission" });
  inv.columnSecurity = columnSecurityCollectionOutcome({
    outcome: "collected", collectedAt, authorizationModel: "power-pages",
    evidenceReferences: ["synthetic:one", "synthetic:two"],
    controls: [
      { id: "one", table: "account", column: "name", roleIds: ["first-role", "second-role"], privileges: ["read", "update"] },
      { id: "two", table: "account", column: "private", roleIds: ["second-role"], privileges: ["read"] },
    ],
  });
  return inv;
}

test("security digest normalizes only declared sets and ignores observation timestamps", () => {
  const inv = securedInventory(), other = structuredClone(inv);
  other.roles.reverse(); other.permissions.reverse();
  other.permissions.forEach(permission => permission.roleIds.reverse());
  other.columnSecurity!.controls.reverse();
  other.columnSecurity!.controls.forEach(control => { control.roleIds.reverse(); control.privileges.reverse(); });
  other.columnSecurity!.evidenceReferences.reverse();
  other.columnSecurity!.collectedAt = "2026-12-13T00:00:00.000Z";
  assert.equal(securityHash(inv), securityHash(other));
  assert.notDeepEqual(other.roles, inv.roles);
});

test("security digest preserves opaque ordered arrays and detects material column changes", () => {
  const inv = securedInventory(), before = securityHash(inv);
  for (const mutate of [
    (copy: typeof inv) => { (copy.roles[1]!.attributes.ordered as string[]).reverse(); },
    (copy: typeof inv) => { copy.columnSecurity!.controls[0]!.column = "private"; },
    (copy: typeof inv) => { copy.columnSecurity!.controls[0]!.privileges = ["create"]; },
    (copy: typeof inv) => { copy.columnSecurity!.controls[0]!.roleIds = ["different"]; },
    (copy: typeof inv) => { copy.columnSecurity!.authorizationModel = "enhanced"; },
    (copy: typeof inv) => { copy.columnSecurity!.status = "FAIL"; },
    (copy: typeof inv) => { copy.permissions[0]!.attributes.read = false; },
    (copy: typeof inv) => { copy.columnSecurity!.reasons.push("first", "second"); },
    (copy: typeof inv) => { delete copy.columnSecurity; },
  ]) {
    const changed = structuredClone(inv); mutate(changed);
    assert.notEqual(securityHash(changed), before);
  }
  inv.columnSecurity!.reasons.push("first", "second");
  const changed = structuredClone(inv); changed.columnSecurity!.reasons.reverse();
  assert.notEqual(securityHash(inv), securityHash(changed));
});
