import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Store } from "../cockpit/store.ts";
import type { Target } from "../cockpit/types.ts";

test("atomic writes preserve existing data, clean up, and recover after filesystem failures", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-write-negative-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const store = new Store(directory);
  await store.initialize();
  const target: Target = {
    id: randomUUID(), name: "Fixture", environment: "uat", orgUrl: "https://fixture.crm.dynamics.com",
    siteUrl: "https://fixture.example.test", siteId: randomUUID(), dataModel: "standard",
    sourceMode: "local", sourcePath: directory, credential: "default", monitorMinutes: 0,
    createdAt: new Date().toISOString(),
  };
  await store.saveTarget(target);
  const path = join(directory, "targets.json");
  const original = await readFile(path, "utf8");
  const rename = fs.promises.rename;
  const unlink = fs.promises.unlink;
  try {
    let attempts = 0;
    fs.promises.rename = async (...args) => {
      attempts++;
      if (attempts <= 2) throw Object.assign(new Error("Fixture sharing violation"), { code: "EBUSY" });
      return rename(...args);
    };
    syncBuiltinESMExports();
    if (process.platform === "win32") {
      await store.saveTarget({ ...target, name: "Retried" });
      assert.equal(attempts, 3);
      assert.equal((await store.targets())[0]?.name, "Retried");
    } else {
      await assert.rejects(store.saveTarget({ ...target, name: "Retried" }), { code: "EBUSY" });
      assert.equal(attempts, 1);
      assert.equal(await readFile(path, "utf8"), original);
    }

    attempts = 0;
    fs.promises.rename = async () => {
      attempts++;
      throw Object.assign(new Error("Fixture permanent sharing violation"), { code: "EPERM" });
    };
    syncBuiltinESMExports();
    const before = await readFile(path, "utf8");
    await assert.rejects(store.saveTarget({ ...target, name: "Exhausted" }), { code: "EPERM" });
    assert.equal(attempts, process.platform === "win32" ? 5 : 1);
    assert.equal(await readFile(path, "utf8"), before);
    assert.deepEqual((await readdir(directory)).filter(name => name.endsWith(".tmp")), []);

    fs.promises.rename = async () => { throw Object.assign(new Error("Fixture rename failure"), { code: "EACCES" }); };
    syncBuiltinESMExports();
    await assert.rejects(store.saveTarget({ ...target, name: "Rejected" }), { code: "EACCES" });
    assert.equal(await readFile(path, "utf8"), before);
    assert.deepEqual((await readdir(directory)).filter(name => name.endsWith(".tmp")), []);

    fs.promises.unlink = async () => { throw Object.assign(new Error("Fixture cleanup failure"), { code: "EACCES" }); };
    syncBuiltinESMExports();
    await assert.rejects(store.saveTarget({ ...target, name: "Cleanup failed" }), error =>
      error instanceof AggregateError && error.errors.length === 2 &&
      /remove its temporary file/.test(error.message));
    assert.equal(await readFile(path, "utf8"), before);
    assert.equal((await readdir(directory)).filter(name => name.endsWith(".tmp")).length, 1);
  } finally {
    fs.promises.rename = rename;
    fs.promises.unlink = unlink;
    syncBuiltinESMExports();
  }
  await store.saveTarget({ ...target, name: "Recovered" });
  assert.equal((await new Store(directory).targets())[0]?.name, "Recovered");
});
