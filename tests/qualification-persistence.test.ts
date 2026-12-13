import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { inventory, scan, sha } from "../fixtures/factory.ts";
import { Store } from "../cockpit/store.ts";
import { missionSchema, targetInputSchema } from "../cockpit/types.ts";
import { assessColumnSecurity } from "../cockpit/security.ts";
import type { Mission, RuntimeCheck } from "../cockpit/types.ts";

test("storage retains source omissions and optional qualification without upgrading legacy evidence", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-qualification-storage-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    const target = { ...targetInputSchema.parse({
      name: "Synthetic persistence fixture", environment: "uat", orgUrl: "https://fixture.crm.dynamics.com",
      siteUrl: "https://fixture.powerappsportals.com", siteId: randomUUID(), dataModel: "standard",
      sourceMode: "local", sourcePath: directory,
    }), id: randomUUID(), createdAt: new Date().toISOString() };
    const inv = inventory();
    inv.orgUrl = target.orgUrl;
    inv.siteId = target.siteId;
    inv.siteUrl = target.siteUrl;
    inv.columnSecurity = {
      contractVersion: 1, authorizationModel: "power-pages", status: "PASS", collectedAt: new Date().toISOString(),
      evidenceReferences: ["synthetic/column-snapshot"],
      controls: [{ id: "fixture-control", table: "fixture_order", column: "fixture_name",
        roleIds: ["fixture-role"], privileges: ["read"] }], reasons: [],
    };
    const source = scan();
    source.manifest = [
      { path: "synthetic.js", disposition: "analyzed", fingerprint: sha("synthetic") },
      { path: "dist", disposition: "excluded-tree", fingerprint: sha("excluded boundary") },
    ];
    source.provenance = {
      contractVersion: 1, acquisition: "operator-local", status: "DECLARED", sourceHash: source.sourceHash,
      orgUrl: target.orgUrl, siteId: target.siteId, releaseId: "synthetic-release",
      artifactHash: sha("synthetic artifact"), buildId: "synthetic-build",
      evidenceReferences: ["synthetic/release-reference"], recordedAt: new Date().toISOString(),
    };
    const mission: Mission = { id: randomUUID(), mode: "live", target, status: "READY", phase: "plan",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), events: [],
      resolutions: [], applied: [], inventory: inv, scan: source, warnings: ["Synthetic fixture only"], gitCommit: null };
    await store.saveMission(mission);
    const restored = await new Store(directory).mission(mission.id);
    assert.deepEqual(restored?.scan?.manifest, source.manifest);
    assert.deepEqual(restored?.scan?.provenance, source.provenance);
    assert.deepEqual(restored?.inventory?.columnSecurity, inv.columnSecurity);
    assert.equal(assessColumnSecurity(restored?.inventory?.columnSecurity).independentlyAttested, false);
    assert.equal(assessColumnSecurity(restored?.inventory?.columnSecurity).status, "UNVERIFIED");
    const legacy: Mission = { ...mission, id: randomUUID(), inventory: inventory(), scan: scan() };
    await store.saveMission(legacy);
    const historical = await new Store(directory).mission(legacy.id);
    assert.equal(historical?.scan?.manifest, undefined);
    assert.equal(historical?.scan?.provenance, undefined);
    assert.equal(historical?.inventory?.columnSecurity, undefined);
    assert.equal(assessColumnSecurity(historical?.inventory?.columnSecurity).status, "UNKNOWN");
    const originalChecks: RuntimeCheck[] = [
      { name: "Synthetic observed read", profile: "Fixture", status: "PASS", message: "Synthetic fixture only" },
      { name: "Synthetic unexecuted write", profile: "Fixture", status: "SKIPPED", message: "Not executed" },
      { name: "Synthetic missing role", profile: "Fixture", status: "UNVERIFIED", message: "No role session" },
    ];
    const migrated = missionSchema.parse({
      ...legacy, status: "VERIFIED", verification: {
        checkedAt: new Date().toISOString(), scope: "read-only", readBackPassed: true, securityUnchanged: true,
        gates: [], complete: true, runtime: originalChecks,
      },
    });
    assert.equal(migrated.status, "CONFIG_VERIFIED");
    assert.equal(migrated.verification?.complete, false);
    assert.equal(migrated.verification?.runtime.filter(check => check.status === "PASS").length, 1);
    assert.ok((migrated.verification?.runtime.length ?? 0) > 3, "Legacy live claims need a visible qualification warning.");
    assert.deepEqual(missionSchema.parse(migrated).verification?.runtime, migrated.verification?.runtime,
      "Repeated parsing must not inflate the recorded-check denominator.");
    const scopedLegacy = missionSchema.parse({ ...migrated,
      verification: { ...migrated.verification, runtime: originalChecks, complete: false } });
    const mandatory = (check: RuntimeCheck) => check.name === "Release and security coverage" &&
      check.profile === "All profiles" && check.status === "UNVERIFIED";
    assert.equal(scopedLegacy.verification?.runtime.length, 4);
    assert.equal(scopedLegacy.verification?.runtime.filter(mandatory).length, 1);
    for (const original of originalChecks) assert.deepEqual(
      scopedLegacy.verification?.runtime.find(check => check.name === original.name), original);
    const roundTrip = missionSchema.parse(JSON.parse(JSON.stringify(scopedLegacy)) as unknown);
    assert.deepEqual(roundTrip.verification?.runtime, scopedLegacy.verification?.runtime);
    assert.equal(roundTrip.status, "CONFIG_VERIFIED");
    assert.equal(roundTrip.verification?.complete, false);
    const forged = missionSchema.parse({ ...scopedLegacy, verification: {
      ...scopedLegacy.verification, runtime: [...originalChecks, {
        name: "Release and security coverage", profile: "All profiles", status: "PASS", message: "Untrusted imported claim",
      }],
    } });
    assert.equal(forged.verification?.runtime.length, 4);
    assert.equal(forged.verification?.runtime.filter(mandatory).length, 1);
    assert.equal(forged.verification?.runtime.filter(check =>
      check.name === "Release and security coverage" && check.status === "PASS").length, 0);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
