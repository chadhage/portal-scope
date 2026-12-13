import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import { assessEnvironment, parseEnvironmentAssessmentInput, reconcileAdministrativeInventory } from "../cockpit/environment.ts";
import type { EnvironmentAssessmentInput, SiteIdentity, SiteOutcome } from "../cockpit/environment.ts";

const site = (id: string, dataModel: SiteIdentity["dataModel"] = "standard"): SiteIdentity => ({ id, name: id, dataModel });
function collected(identity: SiteIdentity): SiteOutcome {
  const value = inventory();
  value.siteId = identity.id;
  value.dataModel = identity.dataModel;
  return { siteId: identity.id, dataModel: identity.dataModel, status: "collected", inventory: value };
}
function input(sites: SiteIdentity[], outcomes: SiteOutcome[] = []): EnvironmentAssessmentInput {
  return {
    environment: "uat", orgUrl: "https://uat.example.invalid", discovery: { status: "complete", sites }, outcomes,
    administrativeInventory: {
      environment: "uat", orgUrl: "https://uat.example.invalid", status: "complete", sites,
      provenance: {
        source: "synthetic independent admin export", recordedAt: "2026-12-12T00:00:00.000Z",
        evidenceReferences: ["synthetic:admin-export"], independence: "independent",
      },
    },
  };
}

test("assesses wildcard settings on disabled and ambiguous tables", () => {
  const one = site("one"), other = site("two", "enhanced");
  const a = collected(one), b = collected(other);
  assert.equal(a.status, "collected"); assert.equal(b.status, "collected");
  a.inventory.settings = [
    { id: "1", name: "Webapi/Account/Fields", value: "*" },
    { id: "2", name: "webapi/account/enabled", value: "false" },
    { id: "3", name: "Webapi/contact/fields", value: "name,*" },
    { id: "4", name: "Webapi/contact/enabled", value: "true" },
    { id: "5", name: "Webapi/other/fields", value: "*" },
  ];
  const result = assessEnvironment(input([one, other], [a, b]));
  assert.equal(result.status, "complete");
  assert.equal(result.wildcardStatus, "present");
  assert.deepEqual(result.sites[0]!.wildcards.map(row => [row.table, row.enabled]),
    [["Account", "disabled"], ["contact", "enabled"], ["other", "unknown"]]);
});

test("organization binding rejects cross-org and unbound inventories even with matching labels and IDs", () => {
  const one = site("one"), row = collected(one); assert.equal(row.status, "collected");
  row.inventory.orgUrl = "https://other.example.invalid";
  const wrong = assessEnvironment(input([one], [row]));
  assert.equal(wrong.status, "incomplete");
  assert.equal(wrong.wildcardStatus, "unknown");
  assert.match(wrong.sites[0]!.reasons.join(), /organization/);
  row.inventory.orgUrl = "https://UAT.example.invalid/";
  assert.equal(assessEnvironment(input([one], [row])).status, "complete");
  for (const orgUrl of [undefined, "http://uat.example.invalid", "https://uat.example.invalid/path"]) {
    const request = input([one], [row]);
    if (orgUrl === undefined) delete request.orgUrl; else request.orgUrl = orgUrl;
    assert.equal(assessEnvironment(request).wildcardStatus, "unknown");
  }
});

test("supplied hostname binding rejects missing and mismatched inventory hostnames", () => {
  const one = { ...site("one"), siteUrl: "https://UAT-site.example.invalid/" };
  const row = collected(one); assert.equal(row.status, "collected");
  assert.equal(assessEnvironment(input([one], [row])).status, "complete");
  for (const siteUrl of ["", "https://other.example.invalid", "https://uat-site.example.invalid/path"]) {
    row.inventory.siteUrl = siteUrl;
    const result = assessEnvironment(input([one], [row]));
    assert.equal(result.sites[0]!.status, "unknown");
    assert.equal(result.wildcardStatus, "unknown");
    assert.match(result.sites[0]!.reasons.join(), /hostname/);
  }
  one.siteUrl = "";
  assert.equal(assessEnvironment(input([one], [row])).sites[0]!.status, "unknown");
});

test("partial, failed, excluded and unassessed sites never become a clean environment", () => {
  const one = site("one"), two = site("two"), three = site("three"), four = site("four");
  const a = collected(one); assert.equal(a.status, "collected");
  a.inventory.errors.push("partial metadata");
  const result = assessEnvironment(input([one, two, three, four], [a,
    { siteId: "two", dataModel: "standard", status: "failed", reason: "denied" },
    { siteId: "three", dataModel: "standard", status: "excluded", reason: "excluded" },
  ]));
  assert.equal(result.status, "incomplete");
  assert.equal(result.wildcardStatus, "unknown");
  assert.deepEqual(result.sites.map(row => row.status), ["incomplete", "incomplete", "excluded", "unknown"]);
});

test("distinguishes empty from incomplete discovery and rejects mismatched outcomes", () => {
  assert.equal(assessEnvironment(input([])).wildcardStatus, "unknown");
  const one = site("one"), row = collected(one); assert.equal(row.status, "collected");
  const partial = assessEnvironment({ ...input([one], [row]), discovery: { status: "incomplete", sites: [one] } });
  assert.equal(partial.wildcardStatus, "unknown");
  row.inventory.siteId = "other";
  assert.equal(assessEnvironment(input([one], [row])).wildcardStatus, "unknown");
  assert.equal(assessEnvironment(input([one, one], [row])).wildcardStatus, "unknown");
});

test("administrative reconciliation preserves missing extra duplicate excluded and empty differences", () => {
  const one = site("one"), two = site("two"), three = site("three", "enhanced");
  const request = input([one, one, three], [
    { siteId: "three", dataModel: "enhanced", status: "excluded", reason: "out of scope declaration" },
  ]);
  request.administrativeInventory!.sites = [one, two, two];
  const result = assessEnvironment(request);
  assert.equal(result.status, "incomplete");
  assert.equal(result.reconciliation.status, "mismatch");
  assert.deepEqual(result.reconciliation.missing, [two]);
  assert.deepEqual(result.reconciliation.extra, [three]);
  assert.deepEqual(result.reconciliation.duplicateAdministrativeSites, [two]);
  assert.deepEqual(result.reconciliation.duplicateDiscoveredSites, [one]);
  assert.deepEqual(result.reconciliation.excluded, [three]);
  assert.equal(result.reconciliation.administrativeSiteCount, 2);
  assert.equal(result.reconciliation.discoveredSiteCount, 2);
  assert.equal(reconcileAdministrativeInventory(input([])).status, "unknown");
});

test("administrative provenance and scope never become independent attestation", () => {
  const one = site("one"), row = collected(one);
  const request = input([one], [row]);
  assert.equal(assessEnvironment(request).reconciliation.status, "matched");
  assert.equal(assessEnvironment(request).authoritative, false);
  request.administrativeInventory!.provenance.independence = "declared";
  assert.equal(assessEnvironment(request).wildcardStatus, "unknown");
  request.administrativeInventory!.provenance.independence = "independent";
  request.administrativeInventory!.orgUrl = "https://other.example.invalid";
  assert.equal(assessEnvironment(request).status, "incomplete");
  delete request.administrativeInventory;
  assert.equal(assessEnvironment(request).reconciliation.status, "mismatch");
  assert.equal(assessEnvironment(request).wildcardStatus, "unknown");
});

test("administrative hostname differences retain expected identities", () => {
  const one = { ...site("one"), siteUrl: "https://uat-site.example.invalid" };
  const request = input([one], [collected(one)]);
  request.administrativeInventory!.sites = [{ ...one, siteUrl: "https://other.example.invalid" }];
  const result = assessEnvironment(request);
  assert.deepEqual(result.reconciliation.hostnameDifferences, request.administrativeInventory!.sites);
  assert.equal(result.status, "incomplete");
});

test("runtime environment input validator accepts JSON intake and rejects invalid structures", () => {
  const request = input([site("one")], [collected(site("one"))]);
  assert.deepEqual(parseEnvironmentAssessmentInput(JSON.parse(JSON.stringify(request))), request);
  assert.throws(() => parseEnvironmentAssessmentInput({ ...request, outcomes: [{ status: "collected" }] }));
  assert.throws(() => parseEnvironmentAssessmentInput({ ...request, authoritative: true }));
  assert.throws(() => parseEnvironmentAssessmentInput({
    ...request, administrativeInventory: { ...request.administrativeInventory, provenance: { source: "untraced" } },
  }));
});

test("denominators distinguish collection states without duplicate or orphan inflation", () => {
  const sites = ["ok", "partial", "failed", "excluded", "unassessed", "duplicate"].map(id => site(id));
  const ok = collected(sites[0]!), partial = collected(sites[1]!);
  assert.equal(ok.status, "collected"); assert.equal(partial.status, "collected");
  ok.inventory.settings.push({ id: "wild", name: "Webapi/account/fields", value: "*" });
  partial.inventory.errors.push("metadata unavailable");
  const request = input(sites, [ok, partial,
    { siteId: "failed", dataModel: "standard", status: "failed", reason: "403" },
    { siteId: "excluded", dataModel: "standard", status: "excluded", reason: "operator exclusion" },
    collected(sites[5]!), collected(sites[5]!), collected(site("orphan")),
  ]);
  request.administrativeInventory!.sites = [...sites, site("missing")];
  const result = assessEnvironment(request);
  assert.deepEqual(result.counts, {
    administrativeListed: 7, administrativeUnique: 7, discoveredListed: 6, discoveredUnique: 6,
    denominator: 7, collected: 2, complete: 1, failed: 1, excluded: 1, unassessed: 3, wildcardPresent: 1,
    missing: 1, extra: 0, duplicateAdministrativeIdentities: 0, duplicateDiscoveredIdentities: 0,
    duplicateOutcomeIdentities: 1, outcomeRows: 7, undiscoveredOutcomeIdentities: 1,
  });
  assert.deepEqual(result.duplicateOutcomes, [{ siteId: "duplicate", dataModel: "standard", outcomeCount: 2 }]);
  assert.deepEqual(result.undiscoveredOutcomes, [{ siteId: "orphan", dataModel: "standard", outcomeCount: 1 }]);
  assert.equal(result.wildcardStatus, "present");
  assert.equal(result.status, "incomplete");
});

test("denominators count repeated discovered identities once and reject mismatched collection identity", () => {
  const one = site("one"), two = site("two"), row = collected(two); assert.equal(row.status, "collected");
  row.inventory.orgUrl = "https://other.example.invalid";
  const result = assessEnvironment(input([one, one, two], [collected(one), row]));
  assert.equal(result.counts.denominator, 2);
  assert.equal(result.counts.collected, 0);
  assert.equal(result.counts.unassessed, 2);
  assert.equal(result.counts.duplicateDiscoveredIdentities, 1);
});

test("malformed duplicate and disabled wildcard settings remain visible despite incomplete metadata", () => {
  const one = site("one"), row = collected(one); assert.equal(row.status, "collected");
  row.inventory.settings = [
    { id: "1", name: "Webapi/account/fields", value: "*" },
    { id: "2", name: "webapi/ACCOUNT/fields", value: "name,*" },
    { id: "3", name: "Webapi/account/enabled", value: "false" },
    { id: "4", name: " Webapi/contact/fields ", value: "*" },
    { id: "5", name: "Webapi//fields", value: "*" },
    { id: "6", name: "Webapi/bad-table/fields", value: "*" },
  ];
  row.inventory.tables = [];
  row.inventory.errors.push("Table metadata not found: account");
  const result = assessEnvironment(input([one], [row]));
  assert.equal(result.status, "incomplete");
  assert.equal(result.wildcardStatus, "present");
  assert.equal(result.sites[0]!.wildcards.length, 5);
  assert.deepEqual(result.sites[0]!.wildcards.map(row => row.enabled), ["disabled", "disabled", "unknown", "unknown", "unknown"]);
  assert.deepEqual(result.sites[0]!.wildcards.map(row => row.nameStatus), ["valid", "valid", "malformed", "malformed", "malformed"]);
  assert.ok(result.sites[0]!.reasons.some(reason => /Duplicate/.test(reason)));
  assert.ok(result.sites[0]!.reasons.some(reason => /Malformed/.test(reason)));
  assert.equal(result.sites[0]!.wildcards[2]!.setting.name, " Webapi/contact/fields ");
});
