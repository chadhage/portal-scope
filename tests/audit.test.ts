import { test } from "node:test";
import assert from "node:assert/strict";
import { auditConfig, auditNames, auditCoverage } from "../audit/index.ts";
import { call, inventory, scan, setFields } from "../fixtures/factory.ts";

test("G1 rejects a wildcard even on a disabled table", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "fixture_name,*");
  inv.settings[0]!.value = "false";
  assert.equal(auditConfig(inv).passed, false);
});
test("G1 rejects an enabled table without a nonempty allow list", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "");
  assert.equal(auditConfig(inv).passed, false);
});
test("G1 rejects an unresolved view and a view on an unsupported version", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "");
  inv.settings.push({ id: "v", name: "Webapi/fixture_order/UseFieldsFromView", value: "true" });
  assert.equal(auditConfig(inv).passed, false);
  inv.tables[0]!.view = { id: "v1", name: "Power Pages Web API Columns", public: true, active: true, columns: ["fixture_name"] };
  inv.siteVersion = "9.8.7.99";
  assert.equal(auditConfig(inv).passed, false);
});
test("G1 rejects duplicate setting rows and incomplete inventory reads", () => {
  const inv = inventory();
  inv.settings.push({ ...inv.settings[0]! });
  inv.errors.push("Read denied");
  assert.equal(auditConfig(inv).passed, false);
});
test("G2 rejects an entity set name in a column list", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "fixture_name,fixture_orders");
  assert.equal(auditNames(inv).passed, false);
});
test("G2 rejects a typo and duplicate logical names", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "fixture_naem,fixture_name,fixture_name");
  const result = auditNames(inv);
  assert.equal(result.passed, false);
  assert.ok(result.failures.some(f => f.code === "INVALID_COLUMN"));
  assert.ok(result.failures.some(f => f.code === "DUPLICATE_COLUMN"));
});
test("G2 rejects an entity set name in the setting path", () => {
  const inv = inventory();
  inv.settings[0]!.name = "Webapi/fixture_orders/enabled";
  assert.equal(auditNames(inv).passed, false);
});
test("G3 rejects a missing related-table expand column", () => {
  const inv = inventory();
  setFields(inv, "fixture_person", "fixture_personid");
  assert.equal(auditCoverage(inv, scan()).passed, false);
});
test("G3 rejects dynamic, unmapped, and absent call sites", () => {
  const inv = inventory();
  const unresolved = call();
  unresolved.status = "UNRESOLVED";
  unresolved.reasons = ["runtime URL"];
  assert.equal(auditCoverage(inv, scan([unresolved])).passed, false);
  const unmapped = call();
  unmapped.entitySet = "not_discovered";
  assert.equal(auditCoverage(inv, scan([unmapped])).passed, false);
  assert.equal(auditCoverage(inv, scan([])).passed, false);
});
test("G1-G3 accept explicit, valid, complete allow lists", () => {
  const inv = inventory();
  assert.equal(auditConfig(inv).passed, true);
  assert.equal(auditNames(inv).passed, true);
  assert.equal(auditCoverage(inv, scan()).passed, true);
});
test("G1-G3 accept a supported view combined with an explicit list", () => {
  const inv = inventory();
  setFields(inv, "fixture_order", "fixture_orderid,fixture_status,fixture_ownerid");
  inv.settings.push({ id: "v", name: "Webapi/fixture_order/UseFieldsFromView", value: "true" });
  inv.tables[0]!.view = { id: "v1", name: "Power Pages Web API Columns", public: true, active: true, columns: ["fixture_name"] };
  assert.equal(auditConfig(inv).passed, true);
  assert.equal(auditNames(inv).passed, true);
  assert.equal(auditCoverage(inv, scan()).passed, true);
});
