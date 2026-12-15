import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { startCockpit } from "../cockpit/server.ts";
import { Store } from "../cockpit/store.ts";
import { assessmentView } from "../cockpit/register.ts";
import { targetInputSchema } from "../cockpit/types.ts";
import type { EnvironmentAssessment } from "../cockpit/environment.ts";
import type { Mission } from "../cockpit/types.ts";

test("persisted environment comparison retains missing and failed sites without authenticating supplied administrative evidence", async () => {
  const directory = await mkdtemp(resolve(".portalscope-environment-api-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  try {
    const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
    const siteId = randomUUID();
    const administrative = {
      id: randomUUID(), receivedAt: new Date().toISOString(), independentVerification: "UNVERIFIED" as const,
      manifest: { contractVersion: 1 as const, orgUrl: "https://fixture.crm.dynamics.com", environment: "uat" as const,
        source: "power-platform-admin-center" as const, capturedAt: new Date().toISOString(),
        evidenceReference: "Synthetic administrative fixture, not tenant evidence",
        sites: [{ id: siteId, name: "Synthetic site", dataModel: "enhanced" as const }] },
    };
    await cockpit.store.saveAdministrativeInventory(administrative);
    const endpoint = `${cockpit.origin}/api/environment-assessments`;
    const request = () => fetch(endpoint, { method: "POST", headers,
      body: JSON.stringify({ administrativeInventoryId: administrative.id }) });
    const first = await request();
    assert.equal(first.status, 201);
    const missing = await first.json() as { assessment: EnvironmentAssessment };
    assert.equal(missing.assessment.counts.missing, 1);
    assert.equal(missing.assessment.authoritative, false);
    assert.notEqual(missing.assessment.status, "complete");
    const target = { ...targetInputSchema.parse({
      name: "Synthetic registered site", orgUrl: administrative.manifest.orgUrl, environment: "uat", siteId,
      siteUrl: "https://fixture.powerappsportals.com", dataModel: "enhanced", sourceMode: "local", sourcePath: directory,
    }), id: randomUUID(), createdAt: new Date().toISOString() };
    await cockpit.store.saveTarget(target);
    const failed: Mission = { id: randomUUID(), target, mode: "live", status: "FAILED", phase: "collect",
      createdAt: "2026-12-12T00:02:00.000Z", updatedAt: "2026-12-12T00:02:00.000Z", events: [],
      resolutions: [], applied: [], warnings: [], gitCommit: null };
    await cockpit.store.saveMission(failed);
    await cockpit.store.saveMission({ ...failed, id: randomUUID(),
      createdAt: "2026-12-12T00:01:00.000Z", error: "Older collection error" });
    const second = await request();
    assert.equal(second.status, 201);
    const denied = await second.json() as { assessment: EnvironmentAssessment; historicalSnapshot: boolean };
    assert.equal(denied.assessment.counts.failed, 1);
    assert.equal(denied.assessment.counts.missing, 0);
    assert.notEqual(denied.assessment.wildcardStatus, "absent");
    assert.equal(denied.historicalSnapshot, true);
    const records = await new Store(directory).environmentAssessments();
    assert.equal(records.length, 2);
    assert.equal(assessmentView(records[0]!).assessment.counts.missing, 1);
    assert.deepEqual(records[1]!.missionReferences, [{ id: failed.id, updatedAt: failed.updatedAt }]);
    assert.deepEqual(records[1]!.input.outcomes, [{ siteId, dataModel: "enhanced", status: "failed",
      reason: "Latest collection failed without an inventory." }]);
    await assert.rejects(cockpit.store.saveEnvironmentAssessment(records[0]!), /cannot be overwritten/);
    assert.equal((await fetch(endpoint, { method: "POST", headers, body: JSON.stringify({
      administrativeInventoryId: administrative.id, independentVerification: "PASS",
    }) })).status, 422);
    assert.equal((await fetch(endpoint)).status, 401);
  } finally { await cockpit.close(); await rm(directory, { recursive: true, force: true }); }
});
