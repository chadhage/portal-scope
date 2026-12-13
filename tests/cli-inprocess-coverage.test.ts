import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sha256 } from "../cockpit/source.ts";

test("CLI demo and evidence intake retain integrity and declaration boundaries", async () => {
  const root = await mkdtemp(join(process.cwd(), ".cli-coverage-"));
  const originalArgv = process.argv;
  const originalExitCode = process.exitCode;
  const originalLocalAppData = process.env.LOCALAPPDATA;
  const log = console.log, error = console.error, warn = console.warn;
  let stdout: string[] = [], stderr: string[] = [];
  console.log = (...values: unknown[]) => { stdout.push(values.map(String).join(" ")); };
  console.error = (...values: unknown[]) => { stderr.push(values.map(String).join(" ")); };
  console.warn = (...values: unknown[]) => { stderr.push(values.map(String).join(" ")); };
  process.env.LOCALAPPDATA = root;
  async function run(...args: string[]) {
    const result = spawnSync(process.execPath, ["cli.ts", ...args], { encoding: "utf8", env: process.env });
    if (result.error) throw result.error;
    return { stdout: result.stdout, stderr: result.stderr, exitCode: result.status };
  }
  try {
    process.exitCode = 0;
    process.argv = [process.execPath, "cli.ts", "demo"];
    await import("../cli.ts");
    const demo = { stdout: stdout.join("\n"), stderr: stderr.join("\n"), exitCode: process.exitCode };
    assert.equal(demo.exitCode, 0, demo.stderr);
    const report = JSON.parse(demo.stdout);
    assert.equal(report.mission.mode, "synthetic");
    const reportPath = join(root, "evidence.json");
    await writeFile(reportPath, JSON.stringify(report));
    const verified = await run("verify", reportPath);
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.equal(JSON.parse(verified.stdout).integrity, "verified");
    assert.match(JSON.parse(verified.stdout).notice, /integrity only/);
    await writeFile(reportPath, JSON.stringify({ ...report, limitations: ["tampered"] }));
    const tampered = await run("verify", reportPath);
    assert.equal(tampered.exitCode, 1);
    assert.match(tampered.stderr, /integrity check failed/);
    await writeFile(reportPath, JSON.stringify({ ...report, mission: {}, integrity: { algorithm: "SHA-256",
      sha256: sha256(JSON.stringify({ format: report.format, mission: {}, limitations: report.limitations })) } }));
    assert.equal((await run("verify", reportPath)).exitCode, 1);

    const expected = { sourceHash: "a".repeat(64), orgUrl: "https://org.example.invalid", siteId: "site",
      releaseId: "release", artifactHash: "b".repeat(64), buildId: "build" };
    const expectedPath = join(root, "expected.json"), candidatePath = join(root, "candidate.json");
    await writeFile(expectedPath, JSON.stringify(expected));
    await writeFile(candidatePath, "null");
    const absent = await run("provenance-check", expectedPath, candidatePath);
    assert.equal(absent.exitCode, 1);
    assert.equal(JSON.parse(absent.stdout).result, null);
    const candidate = { ...expected, contractVersion: 1, acquisition: "operator-local", status: "LINKED",
      evidenceReferences: ["review/one"], recordedAt: "2026-12-12T00:00:00.000Z" };
    await writeFile(candidatePath, JSON.stringify(candidate));
    assert.equal(JSON.parse((await run("provenance-check", expectedPath, candidatePath)).stdout).result.status, "DECLARED");
    await writeFile(candidatePath, JSON.stringify({ ...candidate, siteId: "different" }));
    const mismatch = await run("provenance-check", expectedPath, candidatePath);
    assert.equal(mismatch.exitCode, 1);
    assert.equal(JSON.parse(mismatch.stdout).result.status, "MISMATCH");

    const binding = { sourceHash: "a".repeat(64), behaviorHash: "c".repeat(64), behaviorId: "fixture.read" };
    await writeFile(expectedPath, JSON.stringify(binding));
    await writeFile(candidatePath, JSON.stringify({ ...binding, contractVersion: 1, method: "GET", entitySet: "fixture_orders",
      columns: { fixture_order: ["fixture_name"] }, responseStatus: 200,
      evidenceReference: "review/one", observedAt: "2026-12-12T00:00:00.000Z" }));
    const observation = await run("observation-check", expectedPath, candidatePath);
    assert.equal(observation.exitCode, 0, observation.stderr);
    assert.equal(JSON.parse(observation.stdout).result.unvisitedBranches, "UNPROVEN");
    for (const args of [["verify"], ["provenance-check"], ["observation-check"], ["unknown"],
      ["open", "--port", "1"], ["open", "--data-dir", join(root, "missing")], ["serve", "--port", "70000"]] as string[][]) {
      const result = await run(...args);
      assert.equal(result.exitCode, 1, args.join(" "));
      assert.notEqual(result.stderr, "", args.join(" "));
    }
  } finally {
    process.argv = originalArgv;
    process.exitCode = originalExitCode;
    if (originalLocalAppData === undefined) delete process.env.LOCALAPPDATA; else process.env.LOCALAPPDATA = originalLocalAppData;
    console.log = log; console.error = error; console.warn = warn;
    await rm(root, { recursive: true, force: true });
  }
});
