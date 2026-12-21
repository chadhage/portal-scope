import { test } from "node:test";
import assert from "node:assert/strict";
import { journeySchema, resolutionSchema, sitesSchema, targetInputSchema } from "../cockpit/types.ts";

const target = {
  name: "Synthetic", environment: "uat", orgUrl: "https://org.crm.dynamics.com",
  siteUrl: "https://site.example.invalid", siteId: "00000000-0000-4000-8000-000000000001",
};

test("discovered Dataverse GUIDs remain valid when creating a target", () => {
  const ids = [
    "12345678-1234-e123-b123-123456789abc",
    "ABCDEF12-3456-F789-0123-456789ABCDEF",
  ];
  const { sites } = sitesSchema.parse({
    sites: ids.map((id, index) => ({ id, name: "Synthetic site", dataModel: index ? "enhanced" : "standard" })),
  });
  for (const site of sites) {
    const parsed = targetInputSchema.parse({ ...target, siteId: site.id, dataModel: site.dataModel });
    assert.equal(parsed.siteId, site.id);
  }
});

test("discovery and target intake still reject malformed Dataverse GUIDs", () => {
  for (const id of [
    "not-a-guid", "123456781234e123b123123456789abc",
    "{12345678-1234-e123-b123-123456789abc}",
    "12345678-1234-e123-b123-123456789abg",
    "12345678-1234-e123-b123-123456789abc' or true",
  ]) {
    assert.equal(sitesSchema.safeParse({ sites: [{ id, name: "Synthetic", dataModel: "standard" }] }).success, false, id);
    assert.equal(targetInputSchema.safeParse({ ...target, siteId: id }).success, false, id);
  }
});

test("target intake rejects non-origin, credential-bearing and local destinations", () => {
  for (const siteUrl of [
    "http://site.example.invalid", "https://user:pass@site.example.invalid", "https://site.example.invalid/path",
    "https://site.example.invalid:444", "https://site.example.invalid?token=unsafe",
    "https://site.example.invalid#fragment", "https://127.0.0.1", "https://service.internal",
  ]) {
    assert.equal(targetInputSchema.safeParse({ ...target, siteUrl }).success, false, siteUrl);
  }
  assert.equal(targetInputSchema.safeParse({ ...target, orgUrl: "https://other.example.invalid" }).success, false);
  assert.equal(targetInputSchema.safeParse({ ...target, sourceMode: "local" }).success, false);
  assert.equal(targetInputSchema.safeParse({ ...target, siteVersion: "9.8.8.1" }).success, false);
  assert.equal(targetInputSchema.safeParse({ ...target, siteVersion: "9.8.8.1", siteVersionEvidence: "fixture" }).success, true);
});

test("journey verification requires a feature assertion rather than page existence", () => {
  const base = { name: "Synthetic", profileId: "00000000-0000-4000-8000-000000000001" };
  for (const selector of ["body", "html", ":root", "*"]) {
    assert.equal(journeySchema.safeParse({ ...base, steps: [{ action: "visible", selector }] }).success, false);
  }
  assert.equal(journeySchema.safeParse({ ...base, steps: [{ action: "visible", selector: "#feature" }] }).success, true);
  assert.equal(journeySchema.safeParse({ ...base, steps: [{ action: "text", selector: "body", text: "Expected result" }] }).success, true);
});

test("manual review cannot resolve a read or update without an actual column", () => {
  const base = { callId: "site.js:1", sourceHash: "a".repeat(64), note: "Reviewed synthetic request.",
    confirmed: true, url: "/_api/fixture_orders", entitySet: "fixture_orders", columns: { fixture_order: [] } };
  assert.equal(resolutionSchema.safeParse({ ...base, method: "GET" }).success, false);
  assert.equal(resolutionSchema.safeParse({ ...base, method: "PATCH" }).success, false);
  assert.equal(resolutionSchema.safeParse({ ...base, method: "DELETE" }).success, true);
});
