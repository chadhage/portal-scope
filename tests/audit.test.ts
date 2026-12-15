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

test("view eligibility rejects inactive, private, incorrectly named and empty views", () => {
  for (const view of [
    { public: false, active: true, name: "Power Pages Web API Columns", columns: ["fixture_name"] },
    { public: true, active: false, name: "Power Pages Web API Columns", columns: ["fixture_name"] },
    { public: true, active: true, name: "Other view", columns: ["fixture_name"] },
    { public: true, active: true, name: "Power Pages Web API Columns", columns: [] },
  ]) {
    const inv = inventory();
    inv.settings.push({ id: "v", name: "Webapi/fixture_order/UseFieldsFromView", value: "true" });
    inv.tables[0]!.view = { id: "v1", ...view };
    assert.ok(auditConfig(inv).failures.some(f => f.code === "UNRESOLVED_VIEW"));
  }
});

test("view columns must be distinct valid columns of their primary table", () => {
  const inv = inventory();
  inv.settings.push({ id: "v", name: "Webapi/fixture_order/UseFieldsFromView", value: "true" });
  inv.tables[0]!.view = { id: "v1", public: true, active: true, name: "Power Pages Web API Columns",
    columns: ["fixture_name", "fixture_name", "fixture_nonexistent"] };
  const result = auditNames(inv);
  assert.ok(result.failures.some(f => f.code === "DUPLICATE_COLUMN"));
  assert.ok(result.failures.some(f => f.code === "INVALID_COLUMN"));
});

test("caller audit reports malformed paths, duplicates and disabled related tables", () => {
  const inv = inventory();
  inv.settings.find(setting => setting.name === "Webapi/fixture_person/enabled")!.value = "false";
  const malformed = call();
  malformed.url = "/_api/%ZZ";
  const result = auditCoverage(inv, scan([malformed, { ...malformed }]));
  assert.ok(result.failures.some(f => f.code === "INVALID_CALL_URL"));
  assert.ok(result.failures.some(f => f.code === "DUPLICATE_CALLSITE"));
  assert.ok(result.failures.some(f => f.code === "TABLE_NOT_ENABLED" && f.table === "fixture_person"));
});

test("absent or unrelated settings cannot establish an enabled Web API inventory", () => {
  const inv = inventory();
  inv.settings = [];
  assert.deepEqual(auditConfig(inv).failures.map(row => row.code), ["EMPTY_INVENTORY", "NO_ENABLED_TABLES"]);

  inv.settings.push({ id: "ordinary", name: "Site/Title", value: "Sample site" },
    { id: "diagnostics", name: "Webapi/error/innererror", value: "false" });
  assert.deepEqual(auditConfig(inv).failures.map(row => row.code), ["NO_ENABLED_TABLES"]);
  assert.equal(auditNames(inv).passed, true);
});

test("a missing view version and an empty column token are explicit audit findings", () => {
  const inv = inventory();
  inv.siteVersion = "unknown";
  inv.tables[0]!.view = { id: "v1", public: true, active: true,
    name: "Power Pages Web API Columns", columns: ["fixture_name"] };
  inv.settings.push({ id: "v", name: "Webapi/fixture_order/UseFieldsFromView", value: "true" });
  setFields(inv, "fixture_order", "fixture_name, ,fixture_status");
  assert.ok(auditConfig(inv).failures.some(row => row.code === "UNRESOLVED_VIEW" && row.table === "fixture_order"));
  assert.ok(auditNames(inv).failures.some(row => row.code === "INVALID_COLUMN" && row.message.includes("(empty)")));
});

test("source diagnostics and mismatched resource metadata independently fail caller coverage", () => {
  const request = { ...call(), url: "/_api/fixture_people?$select=fixture_label" };
  const source = scan([request]);
  source.errors.push("One source file could not be collected.");
  assert.deepEqual(auditCoverage(inventory(), source).failures.map(({ code, callSite }) => [code, callSite]), [
    ["SCAN_INCOMPLETE", undefined], ["MISMATCHED_CALL_TABLE", request.id],
  ]);
});
