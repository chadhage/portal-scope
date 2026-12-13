import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, parse } from "node:path";
import { execFileSync } from "node:child_process";
import { capabilities, downloadSource, gitCommit, readSource, sourceUnchanged, toolPath } from "../cockpit/source.ts";
import { inventory } from "../fixtures/factory.ts";

test("source scan preserves YAML scalar locations and reports invalid YAML", async () => {
  const root = await mkdtemp(join(process.cwd(), ".source-boundary-"));
  try {
    await writeFile(join(root, "page.yml"), [
      "title: unrelated",
      "script: |",
      '  fetch("/_api/fixture_orders?$select=fixture_name");',
      'another: \'fetch("/_api/fixture_orders?$select=fixture_status")\'',
    ].join("\n"));
    await writeFile(join(root, "bad.yaml"), "broken: [");
    const scan = await readSource(root, inventory().tables);
    assert.deepEqual(scan.calls.map(call => call.line), [3, 4]);
    assert.ok(scan.calls.every(call => call.status === "RESOLVED" && call.id.includes(":yaml-")));
    assert.ok(scan.calls.every(call => call.sourceHash === scan.files.find(file => file.path === "page.yml")?.sha256));
    assert.ok(scan.errors.some(error => error.includes("Invalid YAML in bad.yaml")));
    assert.equal(await sourceUnchanged(scan), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("source boundaries reject unsafe roots, cancellation and non-boundary links", async () => {
  const root = await mkdtemp(join(process.cwd(), ".source-boundary-"));
  try {
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "nested", "site.js"), 'fetch("/_api/fixture_orders?$select=fixture_name")');
    await symlink(join(root, "nested"), join(root, "linked"), "junction");
    const scan = await readSource(root, inventory().tables);
    assert.ok(scan.manifest.some(entry => entry.path === "linked" && entry.disposition === "symlink"));
    assert.ok(scan.errors.some(error => error.includes("Symlink not followed: linked")));
    assert.equal(await sourceUnchanged(scan), false);
    await assert.rejects(readSource(root, [], () => { throw new Error("cancelled"); }), /cancelled/);
    await assert.rejects(readSource(homedir(), []), /dedicated website source/);
    await assert.rejects(readSource(parse(root).root, []), /dedicated website source/);
    await assert.rejects(readSource(join(root, "nested", "site.js"), []), /dedicated website source/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("tool discovery validates explicit PAC path and source downloads remain disabled", async () => {
  const root = await mkdtemp(join(process.cwd(), ".source-boundary-"));
  const original = process.env.PAC_PATH;
  try {
    const executable = join(root, "pac.exe");
    await writeFile(executable, "synthetic fixture; never executed");
    process.env.PAC_PATH = executable;
    assert.equal(await toolPath("pac"), executable);
    const tools = await capabilities();
    assert.equal(tools.find(tool => tool.name === "Power Platform CLI")?.detail, executable);
    assert.equal(tools.find(tool => tool.name === "Power Platform CLI")?.available, true);
    assert.equal(typeof tools.find(tool => tool.name === "Azure CLI")?.available, "boolean");
    process.env.PAC_PATH = join(root, "pac.txt");
    await assert.rejects(toolPath("pac"), /official pac.exe/);
    process.env.PAC_PATH = root + ".exe";
    await assert.rejects(toolPath("pac"), /ENOENT/);
    await mkdir(join(root, "directory.exe"));
    process.env.PAC_PATH = join(root, "directory.exe");
    await assert.rejects(toolPath("pac"), /official pac.exe/);
    process.env.PAC_PATH = root;
    await assert.rejects(toolPath("pac"), /official pac.exe/);
    await assert.rejects(downloadSource({} as never, "standard", root), /Automatic source download is disabled/);
    execFileSync("git", ["init", "--quiet", root]);
    assert.equal(await gitCommit(root), null);
    execFileSync("git", ["-C", root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "maintenance.auto=false", "-c", "gc.auto=0",
      "commit", "--quiet", "--allow-empty", "-m", "fixture", "-m",
      "Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>"]);
    assert.match((await gitCommit(root))!, /^[a-f0-9]{40,64}$/);
  } finally {
    if (original === undefined) delete process.env.PAC_PATH; else process.env.PAC_PATH = original;
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});
