import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { sha256 } from "../cockpit/source.ts";

const execute = promisify(execFile);

test("local provenance CLI rejects wrong bindings and never authenticates uploaded LINKED claims", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-provenance-cli-"));
  try {
    const expected = { sourceHash: sha256("synthetic source"), orgUrl: "https://fixture.crm.dynamics.com",
      siteId: "synthetic-site", releaseId: "synthetic-release", artifactHash: sha256("synthetic artifact"), buildId: "synthetic-build" };
    const candidate = { ...expected, contractVersion: 1, acquisition: "spa-project", status: "LINKED",
      evidenceReferences: ["synthetic/release-reference"], recordedAt: "2026-12-12T00:00:00.000Z" };
    const expectedPath = join(directory, "expected.json");
    const candidatePath = join(directory, "candidate.json");
    await writeFile(expectedPath, JSON.stringify(expected));
    await writeFile(candidatePath, JSON.stringify(candidate));
    const result = await execute(process.execPath, ["cli.ts", "provenance-check", expectedPath, candidatePath], { cwd: resolve(".") });
    const report = JSON.parse(result.stdout) as { result: { status: string }; notice: string };
    assert.equal(report.result.status, "DECLARED");
    assert.match(report.notice, /not deployed-release proof/);
    await writeFile(candidatePath, JSON.stringify({ ...candidate, siteId: "wrong-site" }));
    await assert.rejects(execute(process.execPath, ["cli.ts", "provenance-check", expectedPath, candidatePath], { cwd: resolve(".") }),
      (error: unknown) => error instanceof Error && "stdout" in error && typeof error.stdout === "string" && error.stdout.includes('"MISMATCH"'));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("local observation CLI retains visited-only semantics and rejects a different behavior", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-observation-cli-"));
  try {
    const expected = { sourceHash: sha256("synthetic source"), behaviorHash: sha256("synthetic behavior"), behaviorId: "fixture.read" };
    const candidate = { ...expected, contractVersion: 1, method: "GET", entitySet: "fixture_orders",
      columns: { fixture_order: ["fixture_name"] }, responseStatus: 200,
      evidenceReference: "synthetic/observations/read.json", observedAt: "2026-12-12T00:00:00.000Z" };
    const expectedPath = join(directory, "expected.json");
    const candidatePath = join(directory, "candidate.json");
    await writeFile(expectedPath, JSON.stringify(expected));
    await writeFile(candidatePath, JSON.stringify(candidate));
    const result = await execute(process.execPath, ["cli.ts", "observation-check", expectedPath, candidatePath], { cwd: resolve(".") });
    const report = JSON.parse(result.stdout) as { result: { coverage: string; unvisitedBranches: string; platformAttestation: boolean } };
    assert.equal(report.result.coverage, "visited-behavior-only");
    assert.equal(report.result.unvisitedBranches, "UNPROVEN");
    assert.equal(report.result.platformAttestation, false);
    await writeFile(candidatePath, JSON.stringify({ ...candidate, behaviorId: "fixture.other" }));
    await assert.rejects(execute(process.execPath, ["cli.ts", "observation-check", expectedPath, candidatePath], { cwd: resolve(".") }),
      /does not match the reviewed source and behavior/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
