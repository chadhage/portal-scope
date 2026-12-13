import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { Store } from "../cockpit/store.ts";
import { Engine } from "../cockpit/engine.ts";
import type { Mission, Target } from "../cockpit/types.ts";

function target(): Target {
  return {
    id: randomUUID(), name: "Stored fixture", environment: "uat",
    orgUrl: "https://fixture.crm.dynamics.com", siteUrl: "https://fixture.powerappsportals.com",
    siteId: randomUUID(), dataModel: "standard", sourceMode: "local",
    sourcePath: resolve("."), credential: "azure-cli", monitorMinutes: 0,
    createdAt: "2026-12-12T00:00:00.000Z",
  };
}

function mission(): Mission {
  return {
    id: randomUUID(), mode: "live", target: target(), status: "COLLECTING", phase: "collect",
    createdAt: "2026-12-12T00:00:00.000Z", updatedAt: "2026-12-12T00:00:00.000Z",
    events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
  };
}

test("concurrent target saves serialize read-modify-write and survive reopening", async () => {
  const directory = await mkdtemp(resolve(".store-resilience-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    const first = target(), second = target();
    const readTargets = store.targets.bind(store);
    let release!: () => void, entered!: () => void, secondRead!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const reading = new Promise<void>(resolve => { entered = resolve; });
    const readSecond = new Promise<void>(resolve => { secondRead = resolve; });
    let reads = 0;
    store.targets = async () => {
      const index = ++reads;
      const snapshot = await readTargets();
      if (index === 1) { entered(); await gate; }
      if (index === 2) secondRead();
      return snapshot;
    };
    const savingFirst = store.saveTarget(first);
    await reading;
    const savingSecond = store.saveTarget(second);
    await new Promise<void>(resolve => setImmediate(resolve));
    // If the second reader entered, hold the first writer until both have stale snapshots.
    if (reads === 2) await readSecond;
    const readsWhileFirstHeld = reads;
    release();
    await Promise.all([savingFirst, savingSecond]);
    const reopened = new Store(directory);
    assert.deepEqual((await reopened.targets()).map(row => row.id).sort(), [first.id, second.id].sort());
    assert.equal(readsWhileFirstHeld, 1, "a second read must wait for the first write");
    await reopened.saveTarget({ ...first, name: "Updated fixture" });
    assert.equal((await new Store(directory).targets()).find(row => row.id === first.id)?.name, "Updated fixture");
    assert.equal((await reopened.targets()).length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history isolates JSON, schema and identity damage without modifying bytes; recovery retains valid missions", async () => {
  const directory = await mkdtemp(resolve(".store-resilience-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    const valid = mission();
    await store.saveMission(valid);
    const damaged = [
      { id: randomUUID(), text: "{broken" },
      { id: randomUUID(), text: JSON.stringify({ id: randomUUID() }) },
      { id: randomUUID(), text: JSON.stringify(mission()) },
    ];
    for (const row of damaged) await writeFile(join(directory, "missions", `${row.id}.json`), row.text);
    await new Engine(store).recover();
    assert.equal((await store.missions()).length, 1);
    assert.equal((await store.mission(valid.id))?.status, "FAILED");
    for (const row of damaged) assert.equal(await readFile(join(directory, "missions", `${row.id}.json`), "utf8"), row.text);
    const reopened = new Store(directory);
    assert.equal((await reopened.missions()).length, 1);
    const diagnostics = reopened.historyDiagnostics();
    assert.deepEqual(diagnostics.map(row => row.missionId).sort(), damaged.map(row => row.id).sort());
    assert.deepEqual(diagnostics.map(row => row.code).sort(), ["INVALID_JSON", "INVALID_SCHEMA", "ID_MISMATCH"].sort());
    await assert.rejects(reopened.mission(damaged[0]!.id), /historical mission/i);
    await writeFile(join(directory, "missions", `${damaged[0]!.id}.json`), JSON.stringify({ ...mission(), id: damaged[0]!.id }));
    await reopened.missions();
    assert.equal(reopened.historyDiagnostics().length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history does not suppress filesystem failures as malformed records", async () => {
  const directory = await mkdtemp(resolve(".store-resilience-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    await mkdir(join(directory, "missions", `${randomUUID()}.json`));
    await assert.rejects(store.missions(), (error: unknown) => error instanceof Error && "code" in error);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("failed target writes remain explicit and do not poison later saves", async () => {
  const directory = await mkdtemp(resolve(".store-resilience-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    await writeFile(join(directory, "targets.json"), "{broken");
    const attempts = await Promise.allSettled([store.saveTarget(target()), store.saveTarget(target())]);
    assert.equal(attempts.every(result => result.status === "rejected"), true);
    await writeFile(join(directory, "targets.json"), "[]");
    const valid = target();
    await store.saveTarget(valid);
    assert.equal((await new Store(directory).targets())[0]?.id, valid.id);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("history reports records missing during a scan and invalid filenames instead of a clean empty history", async () => {
  const directory = await mkdtemp(resolve(".store-resilience-"));
  try {
    const store = new Store(directory);
    await store.initialize();
    const stored = mission();
    await store.saveMission(stored);
    store.mission = async () => undefined;
    await writeFile(join(directory, "missions", "legacy.json"), "{}");
    assert.deepEqual(await store.missions(), []);
    assert.deepEqual(store.historyDiagnostics().map(row => row.code).sort(), ["INVALID_SCHEMA", "MISSING_RECORD"]);
    assert.equal(await readFile(join(directory, "missions", "legacy.json"), "utf8"), "{}");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
