import { test } from "node:test";
import assert from "node:assert/strict";
import { call, inventory, scan, setFields } from "../fixtures/factory.ts";
import { makePlan, relevantSnapshotHash, reviewCalls } from "../cockpit/plan.ts";
import type { Resolution, Target } from "../cockpit/types.ts";

const target: Target = {
  id: "00000000-0000-4000-8000-000000000001", name: "Synthetic",
  environment: "uat", orgUrl: "https://org.example.invalid",
  siteUrl: "https://uat-site.example.invalid", siteId: "00000000-0000-4000-8000-000000000002",
  dataModel: "standard", sourceMode: "local", sourcePath: "fixture",
  credential: "azure-cli", monitorMinutes: 0, createdAt: "2026-12-11T00:00:00.000Z",
};

test("planning refuses unbound or malformed request URLs and invalid requested columns", () => {
  const external = call();
  external.url = "https://other.example.invalid/_api/fixture_orders";
  external.columns.fixture_order!.push("fixture_nonexistent");
  const malformed = { ...call(), id: "malformed", url: "http://[" };
  const result = makePlan(target, inventory(), scan([external, malformed]), []);
  assert.ok(result.exceptions.some(row => row.code === "API_ORIGIN" && row.callId === external.id));
  assert.ok(result.exceptions.some(row => row.code === "INVALID_URL" && row.callId === malformed.id));
  assert.ok(result.exceptions.some(row => row.code === "INVALID_REQUEST_COLUMN" && row.callId === external.id));
  assert.ok(result.changes.every(change => !change.after.includes("fixture_nonexistent")));
});

test("planning rejects missing, duplicate and unsupported no-caller wildcard settings", () => {
  const missing = inventory();
  missing.settings = missing.settings.filter(row => row.name !== "Webapi/fixture_order/fields");
  assert.ok(makePlan(target, missing, scan(), []).exceptions.some(row =>
    row.code === "SETTING_NOT_UNIQUE" && row.table === "fixture_order"));

  const duplicate = inventory();
  duplicate.settings.push({ ...duplicate.settings[1]!, id: "duplicate" });
  assert.ok(makePlan(target, duplicate, scan(), []).exceptions.some(row =>
    row.code === "SETTING_NOT_UNIQUE" && row.table === "fixture_order"));

  const unused = inventory();
  setFields(unused, "fixture_order", "*");
  const result = makePlan(target, unused, scan([]), []);
  assert.ok(result.exceptions.some(row => row.code === "NO_CALLER_EVIDENCE" && row.table === "fixture_order"));
  assert.equal(result.changes.length, 0);
});

test("planning preserves each distinct inventory error in the blocking findings", () => {
  const inv = inventory();
  inv.errors = [
    "Missing display name 'adx_name' for adx_entitypermission(permission-one); access metadata is incomplete.",
    "Missing display name 'adx_name' for adx_entitypermission(permission-two); access metadata is incomplete.",
  ];

  const result = makePlan(target, inv, scan(), []);

  assert.deepEqual(
    result.exceptions.filter(row => row.code === "INVENTORY_INCOMPLETE").map(row => row.message),
    inv.errors,
  );
});

test("plan snapshot binding includes collection coverage and configuration diagnosis", () => {
  const inv = inventory();
  const original = relevantSnapshotHash(inv, scan());
  inv.coverage!.siteSettings.status = "incomplete";
  assert.notEqual(relevantSnapshotHash(inv, scan()), original);
  inv.coverage!.siteSettings.status = "complete";
  inv.configurationIssues!.push("Malformed Web API setting name: Webapi//fields");
  assert.notEqual(relevantSnapshotHash(inv, scan()), original);
});

test("source exclusions cannot hide explicit APIs or incomplete source coverage", () => {
  const candidate = call();
  candidate.apiEvidence = "ambiguous";
  const resolution: Resolution = {
    kind: "out-of-scope", callId: candidate.id, sourceHash: candidate.sourceHash,
    url: "/images/logo.png", note: "The call is a static image, not a Web API request.", confirmed: true,
  };
  assert.equal(reviewCalls(scan([candidate]), [resolution], target).calls.length, 0);
  assert.throws(() => reviewCalls(scan([{ ...candidate, apiEvidence: "explicit" }]), [resolution], target),
    /Explicit Power Pages API callers cannot be excluded/);
  assert.throws(() => reviewCalls(scan([candidate]), [{ ...resolution, url: "/_API/fixture_orders" }], target),
    /Explicit Power Pages API callers cannot be excluded/);
  assert.throws(() => reviewCalls(scan([{ ...candidate, reasons: ["External script dependency is not linked: external.js"] }]),
    [resolution], target), /Incomplete source coverage/);
});
