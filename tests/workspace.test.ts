import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { prepareWorkspace, workspaceInputSchema } from "../cockpit/workspace.ts";

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "portalscope-workspace-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("existing source initializes its own repository and rejects nested directories", async t => {
  const root = await fixture(t);
  const source = join(root, "site");
  await mkdir(source);
  await writeFile(join(source, "page.html"), "existing content");
  const result = await prepareWorkspace({ kind: "existing", directory: source });
  assert.equal(result.directory, source);
  assert.ok((await stat(join(source, ".git"))).isDirectory());
  assert.equal(await readFile(join(source, "page.html"), "utf8"), "existing content");
  const nested = join(source, "nested");
  await mkdir(nested);
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: nested }), /repository root/i);
  await assert.rejects(prepareWorkspace({ kind: "git", directory: join(nested, "clone"), remote: "https://example.com/repo.git" }), /nested repositories/i);
});

test("worktrees and files are not accepted as a working directory", async t => {
  const root = await fixture(t);
  await writeFile(join(root, ".git"), "gitdir: elsewhere\n");
  const unused = async () => assert.fail("must not run");
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: root }, unused), /worktrees/i);
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: join(root, ".git") }, unused), /dedicated working directory/i);
});

test("code-site downloads locate one nested source root and refuse ambiguity", async t => {
  const root = await fixture(t);
  const site = (name: string, folders: string[]) => prepareWorkspace({
    kind: "site", directory: join(root, name), orgUrl: "https://fixture.crm.dynamics.com", siteId: randomUUID(),
    dataModel: "standard", siteType: "spa",
  }, async command => {
    if (command !== "pac.exe") return;
    for (const folder of folders) {
      await mkdir(join(root, name, folder));
      await writeFile(join(root, name, folder, "package.json"), "{}");
    }
  }, "pac.exe");
  assert.equal((await site("one", ["app"])).directory, join(root, "one", "app"));
  await assert.rejects(site("two", ["app", "admin"]), /exactly one identifiable source root/i);
});

test("clone requires a new directory and never accepts credentials in the remote URL", async t => {
  const root = await fixture(t);
  assert.equal(workspaceInputSchema.safeParse({ kind: "git", directory: root, remote: "https://user:secret@example.com/repo.git" }).success, false);
  assert.equal(workspaceInputSchema.safeParse({ kind: "git", directory: root, remote: "https://example.com/repo.git?token=secret" }).success, false);
  const destination = join(root, "clone");
  const commands: string[][] = [];
  const input = workspaceInputSchema.parse({ kind: "git", directory: destination, remote: "https://example.com/repo.git" });
  const result = await prepareWorkspace(input, async (command, args) => { commands.push([command, ...args]); });
  assert.equal(result.directory, destination);
  assert.deepEqual(commands, [["git", "clone", "--", "https://example.com/repo.git", destination]]);
  await assert.rejects(prepareWorkspace(input, async () => assert.fail("must not overwrite")), /already exists/i);
});

test("remotes and directories that could escape the working directory are refused", async t => {
  const root = await fixture(t);
  for (const remote of ["not a url", "--upload-pack=x", "plain-name", "http://example.com/repo.git",
    "file:///C:/repo", "https://example.com/repo.git#ref"]) {
    assert.equal(workspaceInputSchema.safeParse({ kind: "git", directory: root, remote }).success, false, remote);
  }
  for (const remote of ["git@github.com:org/repo.git", "ssh://git@example.com/repo.git"]) {
    assert.equal(workspaceInputSchema.safeParse({ kind: "git", directory: root, remote }).success, true, remote);
  }
  const unused = async () => assert.fail("must not run");
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: "relative" }, unused), /absolute/i);
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: homedir() }, unused), /not a drive or home/i);
  await assert.rejects(prepareWorkspace({ kind: "existing", directory: parse(root).root }, unused), /not a drive or home/i);
  const remote = "https://example.com/repo.git";
  await assert.rejects(prepareWorkspace({ kind: "git", directory: "relative", remote }, unused), /absolute/i);
  for (const name of ["con", "trailing.", "bad!name"]) {
    await assert.rejects(prepareWorkspace({ kind: "git", directory: join(root, name), remote }, unused), /valid new working-directory name/i);
  }
});

test("a failed clone keeps the new directory for inspection and hides command output", async t => {
  const root = await fixture(t);
  const destination = join(root, "clone");
  await assert.rejects(prepareWorkspace({ kind: "git", directory: destination, remote: join(root, "missing") }),
    /Git operation failed.*retained for inspection/i);
  assert.ok((await stat(destination)).isDirectory());
  await assert.rejects(prepareWorkspace({ kind: "git", directory: join(root, "other"), remote: "https://example.com/repo.git" },
    async () => { throw new TypeError("unexpected"); }), TypeError);
});

test("site download selects the requested CLI workflow and reports incomplete source", async t => {
  const root = await fixture(t);
  const destination = join(root, "download");
  const siteId = randomUUID();
  const commands: string[][] = [];
  const result = await prepareWorkspace({
    kind: "site", directory: destination, orgUrl: "https://fixture.crm.dynamics.com", siteId,
    dataModel: "enhanced", siteType: "traditional",
  }, async (command, args) => {
    commands.push([command, ...args]);
    if (command === "pac.exe") {
      const site = join(destination, "fixture");
      await mkdir(site);
      await writeFile(join(site, "fixture.website.yml"), "adx_name: fixture\n");
    }
  }, "pac.exe");
  assert.equal(result.directory, join(destination, "fixture"));
  assert.match(result.notice, /not proof/i);
  assert.deepEqual(commands[0], ["pac.exe", "pages", "download", "--environment", "https://fixture.crm.dynamics.com",
    "--path", destination, "--webSiteId", siteId, "--modelVersion", "2"]);
  assert.deepEqual(commands[1], ["git", "init", "--quiet"]);
  const spa = join(root, "code-site");
  await assert.rejects(prepareWorkspace({
    kind: "site", directory: spa, orgUrl: "https://fixture.crm.dynamics.com", siteId,
    dataModel: "standard", siteType: "spa",
  }, async () => assert.fail("must not run"), ""), /install Power Platform CLI/i);
  await assert.rejects(stat(spa), /ENOENT/);
  await assert.rejects(prepareWorkspace({
    kind: "site", directory: spa, orgUrl: "https://fixture.crm.dynamics.com", siteId,
    dataModel: "standard", siteType: "spa",
  }, async (command, args) => {
    assert.equal(command, "pac.exe");
    assert.equal(args[1], "download-code-site");
  }, "pac.exe"), /not contain exactly one identifiable source root/i);
  assert.ok((await stat(spa)).isDirectory());
});
