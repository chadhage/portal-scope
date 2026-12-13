import { test } from "node:test";
import assert from "node:assert/strict";
import { journeySchema, resolutionSchema, targetInputSchema } from "../cockpit/types.ts";

const target = {
  name: "Synthetic", environment: "uat", orgUrl: "https://org.crm.dynamics.com",
  siteUrl: "https://site.example.invalid", siteId: "00000000-0000-4000-8000-000000000001",
};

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
