import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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
