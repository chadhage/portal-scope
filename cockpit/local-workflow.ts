import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, open, readFile, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { isMap, isScalar, parseDocument } from "yaml";
import { audit, reviewCalls } from "./plan.ts";
import { readSource, sourceUnchanged } from "./source.ts";
import { OperationError } from "./types.ts";
import type { LocalWorkflow, Mission } from "./types.ts";
import type { Store } from "./store.ts";

const execute = promisify(execFile);
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const empty = (): LocalWorkflow => ({ reviews: [], files: [], state: "REVIEWING" });

async function git(root: string, args: string[]): Promise<string> {
  try {
    const result = await execute("git", args, {
      cwd: root, timeout: 120000, maxBuffer: 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_LITERAL_PATHSPECS: "1" },
    });
    return result.stdout;
  } catch (error) {
    const reason = error instanceof Error && "code" in error && error.code === "ENOENT"
      ? "Git was not found." : "Git operation failed.";
    throw new OperationError(`${reason} Check repository state, authentication and permissions; no credentials are shown.`, 409);
  }
}

async function workspace(mission: Mission, store: Store): Promise<string> {
  if (mission.mode !== "live" || !mission.scan || !mission.target.sourcePath) {
    throw new OperationError("A live mission with a local working directory is required.", 422);
  }
  const root = await realpath(mission.scan.sourceRoot);
  const selected = await realpath(mission.target.sourcePath);
  const owned = await realpath(store.directory);
  const fromOwned = relative(owned, root);
  if (root !== selected || fromOwned === "" || (!fromOwned.startsWith(`..${sep}`) && fromOwned !== ".." && !isAbsolute(fromOwned))) {
    throw new OperationError("Use a dedicated external working directory, not a private cockpit source copy.", 422);
  }
  const marker = await lstat(resolve(root, ".git"));
  if (!marker.isDirectory() || marker.isSymbolicLink()) throw new OperationError("The working directory must be a Git repository root.", 422);
  return root;
}

function current(mission: Mission): NonNullable<Mission["plan"]> {
  if (!mission.plan || !mission.scan || !mission.inventory || mission.status !== "READY" ||
      mission.plan.exceptions.length || !mission.plan.changes.length) {
    throw new OperationError("An unblocked, current plan with setting changes is required. Resolve scan exceptions first.", 409);
  }
  return mission.plan;
}

export function validateLocalCoverage(mission: Mission): void {
  const inventory = structuredClone(mission.inventory!);
  for (const change of current(mission).changes) {
    const review = mission.local?.reviews.find(row => row.planHash === mission.plan!.hash && row.settingId === change.settingId);
    if (!review) throw new OperationError("Review every setting against the current plan before applying.", 409);
    const setting = inventory.settings.find(row => row.id === change.settingId);
    if (!setting) throw new OperationError("A reviewed setting is missing from the inventory. Recollect.", 409);
    setting.value = review.columns.join(",");
    if (mission.local?.state === "APPLIED") {
      const applied = mission.local.files.filter(file => file.settingId === change.settingId);
      if (applied.length !== 1 || applied[0]!.value !== setting.value) {
        throw new OperationError("The reviewed columns differ from the recorded local files. Inspect the working directory and recollect.", 409);
      }
    }
  }
  const failures = audit(inventory, reviewCalls(mission.scan!, mission.resolutions, mission.target)).flatMap(gate => gate.failures);
  if (failures.length) {
    throw new OperationError(`The reviewed columns do not cover the analyzed requests or have invalid configuration: ${failures.map(row => row.message).join(" ")}`, 409);
  }
}

export async function reviewLocal(mission: Mission, store: Store, input: {
  planHash: string; settingId: string; columns: string[];
}): Promise<Mission> {
  await workspace(mission, store);
  const plan = current(mission);
  if (plan.hash !== input.planHash || !await sourceUnchanged(mission.scan!)) throw new OperationError("The plan or source changed. Recollect.", 409);
  if (mission.local && mission.local.state !== "REVIEWING") throw new OperationError("This local batch has already started.", 409);
  const change = plan.changes.find(row => row.settingId === input.settingId);
  const table = mission.inventory!.tables.find(row => row.logicalName === change?.table);
  const columns = [...new Set(input.columns)];
  if (!change || !table || !columns.length || columns.some(column => !table.attributes.includes(column))) {
    throw new OperationError("Select one or more valid logical columns for this setting.", 422);
  }
  const local = mission.local ?? empty();
  local.reviews = local.reviews.filter(row => row.settingId !== change.settingId);
  local.reviews.push({ settingId: change.settingId, planHash: plan.hash, columns: columns.sort(), reviewedAt: new Date().toISOString() });
  mission.local = local;
  await store.saveMission(mission);
  return mission;
}

interface Edit { path: string; file: string; before: Buffer; after: Buffer; settingId: string; name: string; value: string; cleanBefore: boolean }
async function findEdits(mission: Mission, root: string): Promise<Edit[]> {
  const plan = current(mission);
  const reviews = mission.local?.reviews ?? [];
  if (plan.changes.some(change => !reviews.some(review => review.planHash === plan.hash && review.settingId === change.settingId))) {
    throw new OperationError("Review every setting against the current plan before applying.", 409);
  }
  for (const change of plan.changes) {
    const review = reviews.find(row => row.planHash === plan.hash && row.settingId === change.settingId)!;
    const table = mission.inventory!.tables.find(row => row.logicalName === change.table);
    if (!table || !review.columns.length || new Set(review.columns).size !== review.columns.length ||
        review.columns.some(column => !table.attributes.includes(column))) {
      throw new OperationError("A saved column review is invalid. Recollect and review again.", 409);
    }
    validateLocalCoverage(mission);
  }
  const candidates = new Map<string, Edit[]>();
  for (const entry of mission.scan!.files.filter(file => /\.ya?ml$/i.test(file.path))) {
    const file = resolve(root, entry.path);
    const rel = relative(root, file);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new OperationError("Invalid source path.", 403);
    const real = await realpath(file);
    if (real.toLowerCase() !== file.toLowerCase() || !(await lstat(file)).isFile()) throw new OperationError("Source paths changed or contain links. Recollect.", 409);
    const before = await readFile(file);
    if (digest(before) !== entry.sha256) throw new OperationError("Source changed during review. Recollect.", 409);
    const text = before.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(before)) continue;
    const doc = parseDocument(text, { uniqueKeys: true });
    if (doc.errors.length || !isMap(doc.contents)) continue;
    for (const prefix of ["adx", "mspp"]) {
      const id = doc.get(`${prefix}_sitesettingid`);
      const name = doc.get(`${prefix}_name`);
      const change = plan.changes.find(row => typeof id === "string" && row.settingId.toLowerCase() === id.toLowerCase() && row.name === name);
      if (!change) continue;
      const value = doc.get(`${prefix}_value`, true);
      if (!isScalar(value) || typeof value.value !== "string" || value.value !== change.before || !value.range) {
        throw new OperationError(`The exported value for ${change.name} differs from the collected setting or cannot be safely edited.`, 409);
      }
      if (value.anchor || ((value.type === "BLOCK_LITERAL" || value.type === "BLOCK_FOLDED") && value.comment)) {
        throw new OperationError(`The exported value for ${change.name} has an anchor or block comment that requires manual editing.`, 409);
      }
      const review = reviews.find(row => row.settingId === change.settingId && row.planHash === plan.hash)!;
      const replacement = review.columns.join(",");
      const originalValue = text.slice(value.range[0], value.range[1]);
      const trailingNewline = /(?:\r\n|\n|\r)$/.exec(originalValue)?.[0] ?? "";
      const afterText = text.slice(0, value.range[0]) + JSON.stringify(replacement) + trailingNewline + text.slice(value.range[1]);
      const editedDocument = parseDocument(afterText, { uniqueKeys: true });
      if (editedDocument.errors.length || editedDocument.get(`${prefix}_value`) !== replacement) {
        throw new OperationError(`The exported value for ${change.name} cannot be safely edited.`, 409);
      }
      const after = Buffer.from(afterText, "utf8");
      const cleanBefore = !(await git(root, ["status", "--porcelain=v1", "--untracked-files=no", "--", entry.path])).trim();
      const edit = { path: entry.path, file, before, after, settingId: change.settingId, name: change.name, value: replacement, cleanBefore };
      candidates.set(change.settingId, [...(candidates.get(change.settingId) ?? []), edit]);
    }
  }
  const edits = plan.changes.map(change => {
    const matches = candidates.get(change.settingId) ?? [];
    if (matches.length !== 1) throw new OperationError(`Expected exactly one exported setting file for ${change.name}; found ${matches.length}.`, 409);
    return matches[0]!;
  });
  if (new Set(edits.map(edit => edit.file.toLowerCase())).size !== edits.length) {
    throw new OperationError("Multiple settings share a file; automatic editing is not supported for that representation.", 422);
  }
  return edits;
}

async function replaceChecked(edit: Edit): Promise<void> {
  const info = await lstat(edit.file);
  if (!info.isFile() || info.isSymbolicLink() || (await realpath(edit.file)).toLowerCase() !== edit.file.toLowerCase() ||
      digest(await readFile(edit.file)) !== digest(edit.before)) {
    throw new OperationError(`Source changed before writing ${edit.path}.`, 409);
  }
  const temporary = resolve(dirname(edit.file), `.portalscope-${randomUUID()}.tmp`);
  try {
    const handle = await open(temporary, "wx", info.mode);
    try { await handle.writeFile(edit.after); await handle.sync(); } finally { await handle.close(); }
    if (digest(await readFile(edit.file)) !== digest(edit.before)) throw new OperationError(`Source changed before writing ${edit.path}.`, 409);
    await rename(temporary, edit.file);
  } finally {
    try { await unlink(temporary); }
    catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  }
}

export async function applyLocal(mission: Mission, store: Store, planHash: string): Promise<Mission> {
  const root = await workspace(mission, store);
  const plan = current(mission);
  if (plan.hash !== planHash || !await sourceUnchanged(mission.scan!)) throw new OperationError("The plan or source changed. Recollect.", 409);
  if (!mission.local) throw new OperationError("Review every setting before applying the local batch.", 409);
  if (mission.local.state !== "REVIEWING") throw new OperationError("This local batch is not available for application.", 409);
  const edits = await findEdits(mission, root);
  mission.local.state = "APPLYING";
  await store.saveMission(mission);
  try {
    for (const edit of edits) {
      await replaceChecked(edit);
      mission.local.files.push({ path: edit.path, beforeHash: digest(edit.before), afterHash: digest(edit.after),
        settingId: edit.settingId, name: edit.name, value: edit.value, cleanBefore: edit.cleanBefore });
      await store.saveMission(mission);
    }
    const after = await readSource(root, mission.inventory!.tables);
    const original = mission.scan!.manifest;
    if (!original || !after.manifest) throw new OperationError("Source manifest is unavailable. Inspect the local files and recollect.", 409);
    const expected = original.map(entry => {
      const edited = mission.local!.files.find(file => file.path === entry.path);
      return edited ? { ...entry, fingerprint: edited.afterHash } : entry;
    });
    if (JSON.stringify(expected) !== JSON.stringify(after.manifest) || after.errors.length) {
      throw new OperationError("Other source files changed during application. Inspect the local files and recollect.", 409);
    }
    mission.local.sourceHashAfter = after.sourceHash;
    mission.local.state = "APPLIED";
    await store.saveMission(mission);
    return mission;
  } catch (error) {
    let unchanged = false;
    if (mission.local.files.length === 0) {
      try { unchanged = await sourceUnchanged(mission.scan!); }
      catch (checkError) {
        mission.local.state = "PARTIAL";
        await store.saveMission(mission);
        throw new AggregateError([error, checkError], "Local application failed and source freshness could not be checked. Inspect the working directory and recollect.");
      }
    }
    mission.local.state = unchanged ? "REVIEWING" : "PARTIAL";
    await store.saveMission(mission);
    throw error;
  }
}

async function validateUnchangedSettings(mission: Mission, root: string): Promise<void> {
  const expected = mission.inventory!.settings.filter(setting => /^Webapi\/[^/]+\/fields$/i.test(setting.name));
  const seen = new Set<string>();
  for (const entry of mission.scan!.files.filter(file => /\.ya?ml$/i.test(file.path))) {
    const file = resolve(root, entry.path);
    const rel = relative(root, file);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) throw new OperationError("Invalid source path.", 403);
    if ((await realpath(file)).toLowerCase() !== file.toLowerCase() || !(await lstat(file)).isFile()) {
      throw new OperationError("Source paths changed or contain links. Recollect.", 409);
    }
    const bytes = await readFile(file);
    if (digest(bytes) !== entry.sha256) throw new OperationError("Source changed during verification. Recollect.", 409);
    const doc = parseDocument(bytes.toString("utf8"), { uniqueKeys: true });
    if (doc.errors.length || !isMap(doc.contents)) continue;
    for (const prefix of ["adx", "mspp"]) {
      const name = doc.get(`${prefix}_name`);
      if (typeof name !== "string" || !/^Webapi\/[^/]+\/fields$/i.test(name)) continue;
      const id = doc.get(`${prefix}_sitesettingid`), value = doc.get(`${prefix}_value`);
      const match = expected.find(setting => setting.name === name && typeof id === "string" && setting.id.toLowerCase() === id.toLowerCase());
      if (!match || seen.has(match.id) || value !== match.value) {
        throw new OperationError(`The exported setting ${name} is ambiguous or differs from the collected website.`, 409);
      }
      seen.add(match.id);
    }
  }
  if (expected.some(setting => !seen.has(setting.id))) {
    throw new OperationError("Not every collected Web API fields setting has a matching local export. Inspect source and recollect.", 409);
  }
}

export async function verifyLocal(mission: Mission, store: Store): Promise<Mission> {
  const root = await workspace(mission, store);
  if (!mission.inventory || !mission.scan || !mission.plan) throw new OperationError("No complete local analysis is recorded.", 409);
  if (!mission.local && mission.plan.changes.length === 0 && mission.plan.exceptions.length === 0 &&
      ["READY", "CONFIG_VERIFIED"].includes(mission.status) && await sourceUnchanged(mission.scan)) {
    await validateUnchangedSettings(mission, root);
    mission.local = { ...empty(), state: "NO_CHANGES", sourceHashAfter: mission.scan.sourceHash };
  }
  const local = mission.local;
  if (!local || !["APPLIED", "NO_CHANGES"].includes(local.state) || !local.sourceHashAfter) throw new OperationError("No complete local application is recorded.", 409);
  if (local.state === "APPLIED") {
    try { validateLocalCoverage(mission); }
    catch (error) {
      delete local.verifiedAt; delete local.completedAt;
      await store.saveMission(mission);
      throw error;
    }
  }
  const scan = await readSource(root, mission.inventory.tables);
  if (scan.sourceHash !== local.sourceHashAfter || scan.errors.length ||
      local.files.some(file => !scan.files.some(entry => entry.path === file.path && entry.sha256 === file.afterHash))) {
    delete local.verifiedAt; delete local.completedAt;
    await store.saveMission(mission);
    throw new OperationError("The working directory changed or contains unsupported input. Inspect it and recollect.", 409);
  }
  local.verifiedAt = new Date().toISOString();
  await store.saveMission(mission);
  return mission;
}

export async function completeLocal(mission: Mission, store: Store): Promise<Mission> {
  await verifyLocal(mission, store);
  mission.local!.completedAt = new Date().toISOString();
  await store.saveMission(mission);
  return mission;
}

export async function commitLocal(mission: Mission, store: Store, message: string): Promise<Mission> {
  const root = await workspace(mission, store);
  await verifyLocal(mission, store);
  const local = mission.local!;
  if (local.commit) throw new OperationError("This local batch has already been committed.", 409);
  if (!local.files.length) throw new OperationError("There are no locally modified files to commit.", 409);
  if (local.files.some(file => !file.cleanBefore)) throw new OperationError("A modified setting file had pre-existing tracked changes; commit it manually after reviewing the diff.", 409);
  const paths = local.files.map(file => file.path);
  let staged = (await git(root, ["diff", "--cached", "--name-only", "-z"])).split("\0").filter(Boolean).sort();
  if (!staged.length) {
    try { await git(root, ["add", "--", ...paths]); }
    catch { throw new OperationError("Git staging failed. Selected files may remain staged; inspect the index before retrying.", 409); }
    staged = (await git(root, ["diff", "--cached", "--name-only", "-z"])).split("\0").filter(Boolean).sort();
  }
  if (JSON.stringify(staged) !== JSON.stringify(paths.map(path => path.replaceAll("\\", "/")).sort())) {
    throw new OperationError("The Git index contains staged changes outside this batch. Inspect the index before continuing.", 409);
  }
  try { await git(root, ["diff", "--quiet", "--", ...paths]); }
  catch { throw new OperationError("The staged batch differs from the verified working files. Inspect the Git index before continuing.", 409); }
  try { await git(root, ["commit", "-m", message]); }
  catch { throw new OperationError("Git commit failed. The selected files remain staged; inspect the index before retrying.", 409); }
  local.commit = (await git(root, ["rev-parse", "HEAD"])).trim();
  await store.saveMission(mission);
  return mission;
}

export async function gitRemotes(mission: Mission, store: Store): Promise<string[]> {
  const root = await workspace(mission, store);
  return (await git(root, ["remote"])).split(/\r?\n/).filter(Boolean);
}

export async function pushLocal(mission: Mission, store: Store, remote: string): Promise<Mission> {
  const root = await workspace(mission, store);
  await verifyLocal(mission, store);
  if (!mission.local?.commit || (await git(root, ["rev-parse", "HEAD"])).trim() !== mission.local.commit) {
    throw new OperationError("Commit this batch and keep it at HEAD before pushing.", 409);
  }
  if (!(await gitRemotes(mission, store)).includes(remote)) throw new OperationError("Choose an existing Git remote.", 422);
  const branch = (await git(root, ["symbolic-ref", "--short", "HEAD"])).trim();
  if (!branch) throw new OperationError("A checked-out branch is required to push.", 409);
  await git(root, ["push", "--", remote, `HEAD:refs/heads/${branch}`]);
  mission.local.pushedAt = new Date().toISOString();
  await store.saveMission(mission);
  return mission;
}
