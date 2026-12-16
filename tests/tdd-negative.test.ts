import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

test("TDD runner rejects malformed requests and preserves existing evidence", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-tdd-negative-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, "tools"));
  await copyFile(resolve("tools", "tdd.mjs"), join(directory, "tools", "tdd.mjs"));
  await mkdir(join(directory, "tests"));
  await writeFile(join(directory, "tests", "fixture.test.mjs"),
    'import { test } from "node:test"; test("fixture", () => {});\n');
  await writeFile(join(directory, "tests", "failure.test.mjs"),
    'import { test } from "node:test"; test("failure", () => { throw new Error("expected fixture failure"); });\n');
  const execute = promisify(execFile);
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = (...args: string[]) => execute(process.execPath, ["tools/tdd.mjs", ...args], { cwd: directory, env });
  await assert.rejects(run(), /Usage:/);
  await assert.rejects(run("../invalid", "green", "tests/fixture.test.mjs"), /Invalid stage/);
  await assert.rejects(run("fixture", "blue", "tests/fixture.test.mjs"), /Usage:/);
  await mkdir(join(directory, "evidence", "tdd"), { recursive: true });
  const saved = join(directory, "evidence", "tdd", "fixture.green.log");
  await writeFile(saved, "Existing evidence\n");
  await assert.rejects(run("fixture", "green", "tests/fixture.test.mjs"), /append-only/);
  assert.equal(await readFile(saved, "utf8"), "Existing evidence\n");
  await assert.rejects(run("unexpected", "red", "tests/fixture.test.mjs"), /Unexpected red outcome/);
  assert.match(await readFile(join(directory, "evidence", "tdd", "unexpected.red.log"), "utf8"), /fixture/);
  await assert.rejects(run("failed", "green", "tests/failure.test.mjs"), /Unexpected green outcome/);
  assert.match(await readFile(join(directory, "evidence", "tdd", "failed.green.log"), "utf8"), /expected fixture failure/);
  const history = JSON.parse(await readFile(join(directory, "evidence", "tdd", "history.json"), "utf8"));
  assert.equal(history.length, 2);
  assert.equal(history[0].exitCode, 0);
  assert.notEqual(history[1].exitCode, 0);
});
