import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { inventory, setFields } from "../fixtures/factory.ts";
import { syntheticSource } from "../cockpit/engine.ts";
import { makePlan } from "../cockpit/plan.ts";
import { readSource } from "../cockpit/source.ts";
import { Store } from "../cockpit/store.ts";
import { prepareWorkspace } from "../cockpit/workspace.ts";
import { startCockpit } from "../cockpit/server.ts";
import { applyLocal, commitLocal, completeLocal, gitRemotes, pushLocal, reviewLocal, verifyLocal } from "../cockpit/local-workflow.ts";
import type { Mission, Target } from "../cockpit/types.ts";

const git = promisify(execFile);
const requiredColumns = ["fixture_name", "fixture_ownerid", "fixture_status"];
async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), "portalscope-local-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "site"), data = join(root, "data");
  await mkdir(source); await mkdir(data);
  await prepareWorkspace({ kind: "existing", directory: source });
  await git("git", ["config", "user.name", "Fixture"], { cwd: source });
  await git("git", ["config", "user.email", "fixture@example.invalid"], { cwd: source });
  const setting = join(source, "setting.yml");
  const original = `# preserve\r\nadx_sitesettingid: s2\r\nadx_name: Webapi/fixture_order/fields\r\nadx_value: '*' # keep comment\r\n`;
  await writeFile(setting, original);
  await writeFile(join(source, "page.js"), syntheticSource);
  await writeFile(join(source, "other.js"), "const unrelated = 1;\n");
  const inv = inventory();
  setFields(inv, "fixture_order", "*");
  const now = new Date().toISOString();
  const target: Target = { id: randomUUID(), name: "Fixture", createdAt: now, environment: "uat",
    orgUrl: "https://fixture.crm.dynamics.com", siteUrl: inv.siteUrl, siteId: randomUUID(),
    dataModel: "standard", sourceMode: "local", sourcePath: source, credential: "azure-cli", monitorMinutes: 0 };
  const scan = await readSource(source, inv.tables);
  const plan = makePlan(target, inv, scan, []);
  assert.equal(plan.exceptions.length, 0, JSON.stringify(plan.exceptions));
  const mission: Mission = { id: randomUUID(), mode: "live", target, status: "READY", phase: "approve",
    createdAt: now, updatedAt: now, inventory: inv, scan, plan, resolutions: [], events: [], warnings: [], applied: [], gitCommit: null };
  const store = new Store(data); await store.initialize(); await store.saveMission(mission);
  return { source, setting, original, mission, store };
}

test("reviewed settings are precisely edited, verified, committed without unrelated files and declared locally", async t => {
  const { source, setting, original, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /review/i);
  await assert.rejects(reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: ["not_a_column"] }), /valid logical columns/i);
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  assert.equal(await readFile(setting, "utf8"), original.replace("'*'", '"fixture_name,fixture_ownerid,fixture_status"'));
  assert.equal(mission.local?.state, "APPLIED");
  assert.equal(mission.applied.length, 0);
  await verifyLocal(mission, store);
  const remote = join(dirname(source), "remote.git");
  await git("git", ["init", "--bare", remote]);
  await git("git", ["remote", "add", "origin", remote], { cwd: source });
  assert.deepEqual(await gitRemotes(mission, store), ["origin"]);
  await assert.rejects(pushLocal(mission, store, "origin"), /commit this batch/i);
  await commitLocal(mission, store, "Update reviewed site settings");
  assert.equal((await git("git", ["log", "-1", "--format=%B"], { cwd: source })).stdout.trim(), "Update reviewed site settings");
  await assert.rejects(commitLocal(mission, store, "Again"), /already been committed/i);
  const committed = await git("git", ["show", "--format=", "--name-only", "HEAD"], { cwd: source });
  assert.equal(committed.stdout.trim(), "setting.yml");
  assert.match((await git("git", ["status", "--porcelain"], { cwd: source })).stdout, /other\.js/);
  await assert.rejects(pushLocal(mission, store, "missing"), /existing Git remote/i);
  await pushLocal(mission, store, "origin");
  assert.match((await git("git", ["--git-dir", remote, "show-ref"])).stdout, new RegExp(mission.local!.commit!));
  await completeLocal(mission, store);
  assert.ok(mission.local?.completedAt);
  assert.ok((await store.mission(mission.id))?.local?.completedAt);
});

test("stale source and ambiguous exports refuse writes", async t => {
  const { setting, mission, store, original } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await writeFile(setting, `${original}# changed\n`);
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /changed/i);
  assert.equal(await readFile(setting, "utf8"), `${original}# changed\n`);
});

test("invalid saved column reviews cannot be applied", async t => {
  const { setting, original, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  mission.local!.reviews[0]!.columns = ["invalid_column"];
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /saved column review is invalid/i);
  assert.equal(await readFile(setting, "utf8"), original);
  assert.equal(mission.local?.state, "REVIEWING");
});

test("pre-existing staged changes block the optional commit", async t => {
  const { source, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  await git("git", ["add", "--", "other.js"], { cwd: source });
  await assert.rejects(commitLocal(mission, store, "Reviewed settings"), /index contains staged changes/i);
  const staged = await git("git", ["diff", "--cached", "--name-only"], { cwd: source });
  assert.equal(staged.stdout.trim(), "other.js");
});

test("verification detects subsequent edits and clears completion", async t => {
  const { setting, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  await completeLocal(mission, store);
  await writeFile(setting, `${await readFile(setting, "utf8")}# later edit\n`);
  await assert.rejects(verifyLocal(mission, store), /changed/i);
  assert.equal(mission.local?.completedAt, undefined);
});

test("concurrent changes to another source file leave the batch partial", async t => {
  const { source, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  const save = store.saveMission.bind(store);
  store.saveMission = async row => {
    await save(row);
    if (row.local?.state === "APPLYING" && row.local.files.length === 1) {
      await writeFile(join(source, "other.js"), "const unrelated = 2;\n");
    }
  };
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /other source files changed/i);
  assert.equal(mission.local?.state, "PARTIAL");
});

test("no-change completion checks exported settings against collected values", async t => {
  const { source, setting, mission, store } = await fixture(t);
  setFields(mission.inventory!, "fixture_order", "fixture_orderid,fixture_name,fixture_status,fixture_ownerid");
  await writeFile(setting, "adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: '*'\n");
  await writeFile(join(source, "second.yml"), "adx_sitesettingid: s4\nadx_name: Webapi/fixture_person/fields\nadx_value: fixture_personid,fixture_label\n");
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  assert.equal(mission.plan.changes.length, 0);
  assert.equal(mission.plan.exceptions.length, 0);
  await assert.rejects(verifyLocal(mission, store), /differs from the collected website/i);
  await writeFile(setting, "adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: fixture_orderid,fixture_name,fixture_status,fixture_ownerid\n");
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await writeFile(join(source, "second.yml"), "adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: fixture_orderid,fixture_name,fixture_status,fixture_ownerid\n");
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await assert.rejects(verifyLocal(mission, store), /ambiguous/i);
  await writeFile(join(source, "second.yml"), "adx_name: unrelated\n");
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await assert.rejects(verifyLocal(mission, store), /not every collected/i);
  await writeFile(join(source, "second.yml"), "adx_sitesettingid: s4\nadx_name: Webapi/fixture_person/fields\nadx_value: fixture_personid,fixture_label\n");
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await completeLocal(mission, store);
  assert.equal(mission.local?.state, "NO_CHANGES");
  assert.ok(mission.local?.completedAt);
  await assert.rejects(commitLocal(mission, store, "Nothing"), /no locally modified files/i);
  await assert.rejects(applyLocal(mission, store, mission.plan.hash), /unblocked, current plan/i);
});

test("authenticated local routes persist a reviewed application without live updates", async t => {
  const { setting, mission, store } = await fixture(t);
  const cockpit = await startCockpit({ root: process.cwd(), port: 0, dataDirectory: store.directory, toolCapabilities: [] });
  try {
    const url = `${cockpit.origin}/api/missions/${mission.id}/local`;
    const headers = { Authorization: `Bearer ${cockpit.accessKey}`, "Content-Type": "application/json" };
    const post = (action: string, value: unknown) => fetch(`${url}/${action}`, { method: "POST", headers, body: JSON.stringify(value) });
    const change = mission.plan!.changes[0]!;
    assert.equal((await post("apply", { confirmed: false, planHash: mission.plan!.hash })).status, 422);
    assert.equal((await post("review", { confirmed: true, planHash: mission.plan!.hash,
      settingId: change.settingId, columns: requiredColumns })).status, 200);
    assert.equal((await post("apply", { confirmed: true, planHash: mission.plan!.hash })).status, 200);
    assert.match(await readFile(setting, "utf8"), /adx_value: "fixture_name,fixture_ownerid,fixture_status"/);
    assert.equal((await post("verify", { confirmed: true })).status, 200);
    assert.equal((await post("commit", { confirmed: true, message: "two\nlines" })).status, 422);
    assert.equal((await post("commit", { confirmed: true, message: "Reviewed settings" })).status, 200);
    const remote = join(dirname(mission.target.sourcePath!), "remote.git");
    await git("git", ["init", "--bare", "--quiet", remote]);
    await git("git", ["remote", "add", "origin", remote], { cwd: mission.target.sourcePath! });
    assert.deepEqual(await (await fetch(`${url}/remotes`, { headers })).json(), { remotes: ["origin"] });
    assert.equal((await post("push", { confirmed: true, remote: "origin" })).status, 200);
    assert.equal((await post("complete", { confirmed: true })).status, 200);
    const result = await fetch(`${cockpit.origin}/api/missions/${mission.id}`, { headers });
    const saved = await result.json() as Mission;
    assert.ok(saved.local?.completedAt);
    assert.equal(saved.applied.length, 0);
  } finally { await cockpit.close(); }
});

test("incomplete reviewed columns cannot be applied or verified", async t => {
  const { setting, original, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: ["fixture_name"] });
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /do not cover.*fixture_status/i);
  assert.equal(await readFile(setting, "utf8"), original);
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  await completeLocal(mission, store);
  mission.local!.reviews[0]!.columns = ["fixture_name"];
  await assert.rejects(completeLocal(mission, store), /reviewed columns/i);
  assert.equal(mission.local?.completedAt, undefined);
  assert.equal((await store.mission(mission.id))?.local?.completedAt, undefined);
});

test("startup invalidates older completion records with incomplete column reviews", async t => {
  const { mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  await completeLocal(mission, store);
  mission.local!.reviews[0]!.columns = ["fixture_name"];
  await store.saveMission(mission);
  const cockpit = await startCockpit({ root: process.cwd(), port: 0, dataDirectory: store.directory, toolCapabilities: [] });
  try {
    const saved = await cockpit.store.mission(mission.id);
    assert.equal(saved?.local?.completedAt, undefined);
    assert.equal(saved?.local?.verifiedAt, undefined);
    assert.match(saved!.events.at(-1)!.message, /completion was invalidated/i);
  } finally { await cockpit.close(); }
});

test("local writes are refused outside a current, unblocked mission in its own repository", async t => {
  const { source, mission, store, original, setting } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  const review = { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns };
  await assert.rejects(reviewLocal({ ...mission, mode: "synthetic" } as Mission, store, review), /live mission/i);
  await assert.rejects(reviewLocal({ ...mission, target: { ...mission.target, sourcePath: dirname(source) } }, store, review), /external working directory/i);
  await assert.rejects(reviewLocal({ ...mission, status: "FAILED" } as Mission, store, review), /unblocked, current plan/i);
  await assert.rejects(reviewLocal(mission, store, { ...review, planHash: "0".repeat(64) }), /plan or source changed/i);
  await assert.rejects(verifyLocal({ ...mission, inventory: undefined } as unknown as Mission, store), /no complete local analysis/i);
  await assert.rejects(verifyLocal(mission, store), /no complete local application/i);
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /review every setting/i);
  await reviewLocal(mission, store, review);
  await assert.rejects(applyLocal(mission, store, "0".repeat(64)), /plan or source changed/i);
  const missing = structuredClone(mission);
  missing.inventory!.settings = missing.inventory!.settings.filter(row => row.id !== change.settingId);
  await assert.rejects(applyLocal(missing, store, mission.plan!.hash), /missing from the inventory/i);
  await assert.rejects(applyLocal({ ...mission, local: { ...mission.local!, reviews: [] } }, store, mission.plan!.hash), /review every setting/i);
  await assert.rejects(commitLocal(mission, store, "Early"), /no complete local application/i);
  await applyLocal(mission, store, mission.plan!.hash);
  await assert.rejects(applyLocal(mission, store, mission.plan!.hash), /plan or source changed|not available/i);
  await assert.rejects(reviewLocal(mission, store, review), /plan or source changed|already started/i);
  assert.notEqual(await readFile(setting, "utf8"), original);
  await rm(join(source, ".git"), { recursive: true, force: true });
  await writeFile(join(source, ".git"), "gitdir: elsewhere\n");
  await assert.rejects(gitRemotes(mission, store), /repository root/i);
});

test("an exported value that differs from the collected setting is never overwritten", async t => {
  const { setting, mission, store } = await fixture(t);
  const drifted = "adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: fixture_name\n";
  await writeFile(setting, drifted);
  mission.scan = await readSource(mission.target.sourcePath!, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await reviewLocal(mission, store, { planHash: mission.plan.hash, settingId: mission.plan.changes[0]!.settingId, columns: requiredColumns });
  await assert.rejects(applyLocal(mission, store, mission.plan.hash), /differs from the collected setting/i);
  assert.equal(await readFile(setting, "utf8"), drifted);
});

test("a setting exported into two files is never edited", async t => {
  const { source, setting, original, mission, store } = await fixture(t);
  await writeFile(join(source, "copy.yml"), original);
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await reviewLocal(mission, store, { planHash: mission.plan.hash, settingId: mission.plan.changes[0]!.settingId, columns: requiredColumns });
  await assert.rejects(applyLocal(mission, store, mission.plan.hash), /found 2/i);
  assert.equal(await readFile(setting, "utf8"), original);
});

test("a commit with pre-existing tracked edits or a moved HEAD is left to the user", async t => {
  const { source, setting, original, mission, store } = await fixture(t);
  await git("git", ["add", "--", "setting.yml"], { cwd: source });
  await git("git", ["commit", "--quiet", "-m", "baseline"], { cwd: source });
  await writeFile(setting, `${original}# local edit\r\n`);
  mission.scan = await readSource(source, mission.inventory!.tables);
  mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
  await reviewLocal(mission, store, { planHash: mission.plan.hash, settingId: mission.plan.changes[0]!.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan.hash);
  await assert.rejects(commitLocal(mission, store, "Reviewed settings"), /pre-existing tracked changes/i);
  mission.local!.commit = "0".repeat(40);
  await assert.rejects(pushLocal(mission, store, "origin"), /keep it at HEAD/i);
});

test("block scalar edits preserve the following YAML key", async t => {
  for (const indicator of ["|-", ">-"]) {
    const { setting, mission, store } = await fixture(t);
    const original = `adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: ${indicator}\n  *\nadx_description: keep\n`;
    await writeFile(setting, original);
    mission.scan = await readSource(mission.target.sourcePath!, mission.inventory!.tables);
    mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
    await reviewLocal(mission, store, { planHash: mission.plan.hash, settingId: mission.plan.changes[0]!.settingId, columns: requiredColumns });
    await applyLocal(mission, store, mission.plan.hash);
    assert.equal(await readFile(setting, "utf8"), original.replace(`${indicator}\n  *`, '"fixture_name,fixture_ownerid,fixture_status"'));
  }
});

test("anchored and block-commented values are refused without changing the file", async t => {
  for (const value of ["&v '*'\nadx_copy: *v", "|- # keep this comment\n  *"]) {
    const { setting, mission, store } = await fixture(t);
    const original = `adx_sitesettingid: s2\nadx_name: Webapi/fixture_order/fields\nadx_value: ${value}\n`;
    await writeFile(setting, original);
    mission.scan = await readSource(mission.target.sourcePath!, mission.inventory!.tables);
    mission.plan = makePlan(mission.target, mission.inventory!, mission.scan, []);
    await reviewLocal(mission, store, { planHash: mission.plan.hash, settingId: mission.plan.changes[0]!.settingId, columns: requiredColumns });
    await assert.rejects(applyLocal(mission, store, mission.plan.hash), /anchor or block comment/);
    assert.equal(await readFile(setting, "utf8"), original);
  }
});

test("interrupted local application is marked for inspection on restart", async t => {
  const { setting, original, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  mission.local!.state = "APPLYING";
  await store.saveMission(mission);
  await writeFile(setting, original.replace("'*'", '"fixture_name"'));
  const cockpit = await startCockpit({ root: process.cwd(), port: 0, dataDirectory: store.directory, toolCapabilities: [] });
  try {
    const saved = await cockpit.store.mission(mission.id);
    assert.equal(saved?.local?.state, "PARTIAL");
    assert.match(saved!.events.at(-1)!.message, /inspect.*git diff.*recollect/i);
  } finally { await cockpit.close(); }
});

test("an interrupted application with unchanged source can be retried", async t => {
  const { mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  mission.local!.state = "APPLYING";
  await store.saveMission(mission);
  const cockpit = await startCockpit({ root: process.cwd(), port: 0, dataDirectory: store.directory, toolCapabilities: [] });
  try {
    const saved = (await cockpit.store.mission(mission.id))!;
    assert.equal(saved.local?.state, "REVIEWING");
    await applyLocal(saved, cockpit.store, saved.plan!.hash);
    assert.equal(saved.local?.state, "APPLIED");
  } finally { await cockpit.close(); }
});

test("failed commit hook can be retried only with the verified staged batch", async t => {
  const { source, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await applyLocal(mission, store, mission.plan!.hash);
  const hook = join(source, ".git", "hooks", "pre-commit");
  await writeFile(hook, "#!/bin/sh\nexit 1\n");
  await chmod(hook, 0o755);
  await assert.rejects(commitLocal(mission, store, "Reviewed settings"), /commit failed/i);
  await writeFile(join(source, "setting.yml"), "modified by a hook\n");
  await git("git", ["add", "--", "setting.yml"], { cwd: source });
  await writeFile(join(source, "setting.yml"), `# preserve\r\nadx_sitesettingid: s2\r\nadx_name: Webapi/fixture_order/fields\r\nadx_value: "fixture_name,fixture_ownerid,fixture_status" # keep comment\r\n`);
  await rm(hook);
  await assert.rejects(commitLocal(mission, store, "Reviewed settings"), /staged batch differs/i);
  await git("git", ["add", "--", "setting.yml"], { cwd: source });
  await commitLocal(mission, store, "Reviewed settings");
  assert.ok(mission.local?.commit);
});

test("a failed local write can be retried if no source file changed", { skip: process.platform !== "win32" }, async t => {
  const { setting, mission, store } = await fixture(t);
  const change = mission.plan!.changes[0]!;
  await reviewLocal(mission, store, { planHash: mission.plan!.hash, settingId: change.settingId, columns: requiredColumns });
  await chmod(setting, 0o444);
  try { await assert.rejects(applyLocal(mission, store, mission.plan!.hash)); }
  finally { await chmod(setting, 0o666); }
  assert.equal(mission.local?.state, "REVIEWING");
  await applyLocal(mission, store, mission.plan!.hash);
  assert.equal(mission.local?.state, "APPLIED");
});
