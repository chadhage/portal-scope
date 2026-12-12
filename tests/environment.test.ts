import { test } from "node:test";
import assert from "node:assert/strict";
import { inventory } from "../fixtures/factory.ts";
import { assessEnvironment } from "../cockpit/environment.ts";
import type { EnvironmentAssessmentInput, SiteIdentity, SiteOutcome } from "../cockpit/environment.ts";

const site = (id: string, dataModel: SiteIdentity["dataModel"] = "standard"): SiteIdentity => ({ id, name: id, dataModel });
function collected(identity: SiteIdentity): SiteOutcome {
  const value = inventory();
  value.siteId = identity.id;
  value.dataModel = identity.dataModel;
  return { siteId: identity.id, dataModel: identity.dataModel, status: "collected", inventory: value };
}
function input(sites: SiteIdentity[], outcomes: SiteOutcome[] = []): EnvironmentAssessmentInput {
  return { environment: "uat", discovery: { status: "complete", sites }, outcomes };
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
  assert.equal(assessEnvironment(input([])).wildcardStatus, "no-sites");
  const one = site("one"), row = collected(one); assert.equal(row.status, "collected");
  const partial = assessEnvironment({ ...input([one], [row]), discovery: { status: "incomplete", sites: [one] } });
  assert.equal(partial.wildcardStatus, "unknown");
  row.inventory.siteId = "other";
  assert.equal(assessEnvironment(input([one], [row])).wildcardStatus, "unknown");
  assert.equal(assessEnvironment(input([one, one], [row])).wildcardStatus, "unknown");
});
