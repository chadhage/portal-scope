import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeCacheRetry, normalizeReleaseSecurityWarnings, redactEvidence, releaseSecurityWarning, scopedDimensions } from "../cockpit/verification.ts";
import type { RuntimeCheck } from "../cockpit/types.ts";
import { inventory, scan } from "../fixtures/factory.ts";
import { columnDenialStatus } from "../cockpit/runtime.ts";

test("cache retry preserves mandatory warnings and never replays journey claims", () => {
  const journey: RuntimeCheck = { name: "Feature [journey:profile:one]", profile: "Reader", status: "PASS", message: "Observed once" };
  const mutation: RuntimeCheck = { name: "POST [mutation:profile:one]", profile: "Reader", status: "UNVERIFIED", message: "Not attributed" };
  const probe: RuntimeCheck = { name: "GET", profile: "Reader", status: "PASS", message: "Cache refreshed" };
  let checks = [releaseSecurityWarning(), journey, mutation];
  for (let retry = 0; retry < 3; retry++) checks = mergeCacheRetry(checks, [probe, journey]);
  const reloaded = JSON.parse(JSON.stringify(checks)) as RuntimeCheck[];
  assert.equal(reloaded.filter(row => row.name === releaseSecurityWarning().name).length, 1);
  assert.equal(reloaded.find(row => row.name === releaseSecurityWarning().name)?.status, "UNVERIFIED");
  assert.equal(reloaded.filter(row => row.name === journey.name).length, 1);
  assert.equal(reloaded.find(row => row.name === mutation.name)?.status, "UNVERIFIED");
});

test("read-only retry suppresses coverage placeholders only for a profile with a passing journey", () => {
  const journey: RuntimeCheck = { name: "Search [journey:reader:one]", profile: "Reader", status: "PASS", message: "Observed once" };
  const previousFailure: RuntimeCheck = { ...journey, name: "Search [journey:viewer:one]", profile: "Viewer", status: "FAIL" };
  const placeholder: RuntimeCheck = { name: "Profile coverage [coverage:reader]", profile: "Reader", status: "UNVERIFIED", message: "Not replayed" };
  const unresolvedProfile = { ...placeholder, name: "Profile coverage [coverage:viewer]", profile: "Viewer" };
  const passingWarning = { ...releaseSecurityWarning(), status: "PASS" as const };
  const merged = mergeCacheRetry([journey, previousFailure], [placeholder, unresolvedProfile, passingWarning]);
  assert.deepEqual(merged, [unresolvedProfile, journey, previousFailure, releaseSecurityWarning()]);
  assert.deepEqual(normalizeReleaseSecurityWarnings([...merged, passingWarning]), merged);
});

test("malformed URLs are redacted rather than copied to exported warning text", () => {
  const warnings = ["Unavailable https://[invalid-host/private-query?token=sample"];
  assert.deepEqual(redactEvidence(warnings), ["Unavailable [redacted URL]"]);
});

test("configuration PASS cannot collapse unknown legacy security release runtime or sign-off dimensions", () => {
  const inv = inventory(), source = scan();
  const verified = { readBackPassed: true, securityUnchanged: true, gates: [],
    runtime: [{ name: "GET", profile: "Reader", status: "PASS" as const, message: "Read only" }] };
  const legacy = scopedDimensions({ mode: "live", inventory: inv, scan: source }, verified);
  assert.equal(legacy.configuration.status, "PASS");
  assert.equal(legacy.columnSecurity.status, "UNKNOWN");
  assert.equal(legacy.provenance.status, "UNKNOWN");
  assert.equal(legacy.runtime.status, "UNVERIFIED");
  assert.equal(legacy.signOff.status, "UNKNOWN");
  inv.columnSecurity = { contractVersion: 1, authorizationModel: "enhanced", status: "PASS",
    collectedAt: new Date().toISOString(), evidenceReferences: ["operator-reference"], controls: [], reasons: [] };
  source.provenance = { contractVersion: 1, acquisition: "spa-project", status: "LINKED", sourceHash: source.sourceHash,
    orgUrl: inv.orgUrl, siteId: inv.siteId, releaseId: "release", artifactHash: "a".repeat(64), buildId: "build",
    evidenceReferences: ["operator-reference"], recordedAt: new Date().toISOString() };
  const imported = scopedDimensions({ mode: "live", inventory: inv, scan: source }, verified);
  assert.equal(imported.columnSecurity.status, "UNVERIFIED");
  assert.equal(imported.provenance.status, "UNVERIFIED");
  assert.equal(scopedDimensions({ mode: "live", inventory: inv, scan: source },
    { ...verified, securityUnchanged: false }).columnSecurity.status, "FAIL");
  assert.equal(scopedDimensions({ mode: "live", inventory: inv, scan: source },
    { ...verified, gates: [{ id: "G1", passed: false, failures: [] }] }).configuration.status, "FAIL");
});

test("only explicit field-policy denial can pass a negative column probe", () => {
  assert.equal(columnDenialStatus(400, "Attribute is not enabled for Web API.", "private"), "PASS");
  assert.equal(columnDenialStatus(403, "Column private access denied.", "private"), "PASS");
  for (const [status, message] of [[400, "Web API error"], [403, "Permission denied"], [401, "Attribute private not allowed"],
    [403, "Session expired; column private not allowed"], [404, "Attribute private not found"], [500, "Attribute private not enabled"]] as const) {
    assert.equal(columnDenialStatus(status, message, "private"), "UNVERIFIED");
  }
  assert.equal(columnDenialStatus(200, "", "private"), "FAIL");
});
