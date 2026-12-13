import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { startCockpit } from "../cockpit/server.ts";
import { targetInputSchema } from "../cockpit/types.ts";
import { sha256 } from "../cockpit/source.ts";
import type { Mission } from "../cockpit/types.ts";

test("handoff routes validate authenticated scoped requests before dispatching to the guarded engine", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-handoff-api-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
  try {
    const target = { ...targetInputSchema.parse({
      name: "Synthetic dispatch fixture", environment: "uat", orgUrl: "https://fixture.crm.dynamics.com",
      siteUrl: "https://fixture.powerappsportals.com", siteId: randomUUID(), dataModel: "standard",
      sourceMode: "local", sourcePath: directory,
    }), id: randomUUID(), createdAt: new Date().toISOString() };
    const mission: Mission = { id: randomUUID(), target, mode: "live", status: "READY", phase: "plan",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), events: [],
      resolutions: [], applied: [], warnings: ["Synthetic route-dispatch fixture only"], gitCommit: null };
    const calls: string[] = [];
    const approvalId = randomUUID();
    cockpit.engine.draftHandoff = async id => { assert.equal(id, mission.id); calls.push("draft"); return mission; };
    cockpit.engine.approveHandoff = async (id, input) => {
      assert.equal(id, mission.id); assert.equal(input.artifactDigest, sha256("fixture artifact"));
      calls.push("approve"); return mission;
    };
    cockpit.engine.prepareHandoff = async (id, approval) => {
      assert.equal(id, mission.id); assert.equal(approval, approvalId); calls.push("prepare"); return mission;
    };
    cockpit.engine.revokeHandoff = async (id, approval) => {
      assert.equal(id, mission.id); assert.equal(approval, approvalId); calls.push("revoke"); return mission;
    };
    cockpit.engine.declareExternal = async (id, input) => {
      assert.equal(id, mission.id); assert.equal(input.declaredStatus, "UNKNOWN"); calls.push("declare"); return mission;
    };
    const endpoint = `${cockpit.origin}/api/missions/${mission.id}/handoff`;
    const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
    const post = (action: string, value: unknown, extra: Record<string, string> = {}) =>
      fetch(`${endpoint}/${action}`, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(value) });
    assert.equal((await fetch(`${endpoint}/draft`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true }) })).status, 401);
    assert.equal((await post("draft", { confirmed: true }, { Origin: "https://unrelated.example.invalid" })).status, 403);
    assert.equal((await post("draft", { confirmed: true, liveWrite: true })).status, 422);
    assert.deepEqual(calls, []);
    assert.equal((await post("draft", { confirmed: true })).status, 200);
    const approval = {
      target: { id: target.id, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId,
        environment: target.environment, dataModel: "standard" },
      planHash: sha256("fixture plan"), artifactDigest: sha256("fixture artifact"), confirmed: true,
      reviewer: "Synthetic reviewer", note: "Synthetic local routing assertion only",
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    };
    assert.equal((await post("approve", { ...approval, confirmed: false })).status, 422);
    assert.equal((await post("approve", approval)).status, 200);
    assert.equal((await post("prepare", { approvalId: "not-an-id", confirmed: true })).status, 422);
    assert.equal((await post("prepare", { approvalId, confirmed: true })).status, 200);
    assert.equal((await post("revoke", { approvalId, confirmed: true })).status, 200);
    assert.equal((await post("declare", { declarationId: randomUUID(), planHash: approval.planHash,
      artifactDigest: approval.artifactDigest, declaredStatus: "UNKNOWN", confirmed: true,
      note: "Synthetic operator declaration with uncertain outcome" })).status, 200);
    assert.deepEqual(calls, ["draft", "approve", "prepare", "revoke", "declare"]);
  } finally { await cockpit.close(); await rm(directory, { recursive: true, force: true }); }
});
