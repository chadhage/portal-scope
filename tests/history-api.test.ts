import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { startCockpit } from "../cockpit/server.ts";
import { stateSchema } from "../cockpit/types.ts";
import type { Mission } from "../cockpit/types.ts";

test("registered-target consumers can request complete mission history without silently using the fifty-row window", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-history-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  try {
    const target = {
      id: randomUUID(), name: "Synthetic history target", environment: "uat" as const,
      orgUrl: "https://fixture.crm.dynamics.com", siteUrl: "https://fixture.powerappsportals.com",
      siteId: randomUUID(), dataModel: "standard" as const, sourceMode: "local" as const,
      sourcePath: directory, credential: "azure-cli" as const, monitorMinutes: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
    };
    await cockpit.store.saveTarget(target);
    for (let index = 0; index < 51; index++) {
      const timestamp = new Date(Date.UTC(2026, 11, 12, 0, index)).toISOString();
      const mission: Mission = {
        id: randomUUID(), mode: "live", target, status: "FAILED", phase: "collect",
        createdAt: timestamp, updatedAt: timestamp, events: [], resolutions: [], applied: [],
        warnings: ["Synthetic persisted history fixture; no collection attempted."], gitCommit: null,
      };
      await cockpit.store.saveMission(mission);
    }
    const headers = { Authorization: `Bearer ${cockpit.accessKey}` };
    const recent = await fetch(`${cockpit.origin}/api/state`, { headers });
    assert.equal(recent.status, 200);
    assert.equal(stateSchema.parse(await recent.json()).missions.length, 50);
    const all = await fetch(`${cockpit.origin}/api/state?history=all`, { headers });
    assert.equal(all.status, 200);
    const state = stateSchema.parse(await all.json());
    assert.equal(state.missions.length, 51);
    assert.equal(state.targets.length, 1);
    assert.equal(state.missions.every(mission => mission.status === "FAILED"), true);
    assert.equal((await fetch(`${cockpit.origin}/api/state?history=unknown`, { headers })).status, 422);
    assert.equal((await fetch(`${cockpit.origin}/api/state?history=all`)).status, 401);
  } finally {
    await cockpit.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("damaged history is visible after startup and blocks registered environment snapshots without altering evidence", async () => {
  const directory = await mkdtemp(resolve(".history-api-"));
  const id = randomUUID();
  const filename = join(directory, "missions", `${id}.json`);
  await mkdir(join(directory, "missions"));
  await writeFile(filename, "{damaged history");
  let cockpit: Awaited<ReturnType<typeof startCockpit>> | undefined;
  try {
    cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
    const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
    const response = await fetch(`${cockpit.origin}/api/state?history=all`, { headers });
    assert.equal(response.status, 200);
    const state = await response.json() as { missions: unknown[]; historyDiagnostics: { missionId: string; code: string; message: string }[] };
    assert.equal(state.missions.length, 0);
    assert.equal(state.historyDiagnostics[0]?.missionId, id);
    assert.equal(state.historyDiagnostics[0]?.code, "INVALID_JSON");
    assert.match(state.historyDiagnostics[0]!.message, /incomplete|unavailable/i);
    const historical = await fetch(`${cockpit.origin}/api/environment-assessments`, { headers });
    const view = await historical.json() as { historyDiagnostics: unknown[]; notice: string };
    assert.equal(view.historyDiagnostics.length, 1);
    assert.match(view.notice, /incomplete/i);
    const inventory = await fetch(`${cockpit.origin}/api/administrative-inventories`, {
      method: "POST", headers, body: JSON.stringify({
        contractVersion: 1, orgUrl: "https://fixture.crm.dynamics.com", environment: "uat",
        source: "pac", capturedAt: "2026-12-12T00:00:00.000Z",
        evidenceReference: "fixture only; no tenant requests", sites: [],
      }),
    });
    assert.equal(inventory.status, 201);
    const record = await inventory.json() as { id: string };
    const assessment = await fetch(`${cockpit.origin}/api/environment-assessments`, {
      method: "POST", headers, body: JSON.stringify({ administrativeInventoryId: record.id }),
    });
    assert.equal(assessment.status, 409);
    assert.match((await assessment.json() as { error: string }).error, /history.*incomplete/i);
    assert.equal((await cockpit.store.environmentAssessments()).length, 0);
    assert.equal((await fetch(`${cockpit.origin}/api/state?history=all`)).status, 401);
    assert.equal(await readFile(filename, "utf8"), "{damaged history");
    await cockpit.close();
    cockpit = undefined;
    cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
    const reopened = await fetch(`${cockpit.origin}/api/state?history=all`, {
      headers: { Authorization: `Bearer ${cockpit.accessKey}` },
    });
    assert.equal((await reopened.json() as { historyDiagnostics: unknown[] }).historyDiagnostics.length, 1);
  } finally {
    await cockpit?.close();
    await rm(directory, { recursive: true, force: true });
  }
});
