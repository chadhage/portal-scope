import { execFile } from "node:child_process";
import { lstat, mkdir, readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, parse, resolve } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { toolPath } from "./source.ts";
import { OperationError, targetInputSchema } from "./types.ts";

const directory = z.string().trim().min(1).max(1024);
const gitRemote = z.string().trim().min(1).max(2048).refine(value => {
  if (/[\s\x00-\x1f]/.test(value) || value.startsWith("-")) return false;
  if (/^git@[a-z0-9.-]+:[a-z0-9._~/-]+$/i.test(value)) return true;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "ssh:") && !!url.hostname &&
      !url.password && (url.protocol === "ssh:" || !url.username) && !url.search && !url.hash;
  } catch {
    return false;
  }
}, "Use an HTTPS or SSH Git remote without embedded credentials.");

export const workspaceInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("existing"), directory }).strict(),
  z.object({ kind: z.literal("git"), directory, remote: gitRemote }).strict(),
  z.object({
    kind: z.literal("site"), directory,
    orgUrl: targetInputSchema.shape.orgUrl, siteId: targetInputSchema.shape.siteId,
    dataModel: z.enum(["standard", "enhanced"]), siteType: z.enum(["traditional", "spa"]),
  }).strict(),
]);
export type WorkspaceInput = z.infer<typeof workspaceInputSchema>;

const execute = promisify(execFile);
type Runner = (command: string, args: string[], cwd: string) => Promise<void>;
async function run(command: string, args: string[], cwd: string): Promise<void> {
  try {
    await execute(command, args, {
      cwd, timeout: 8 * 60_000, maxBuffer: 1024 * 1024, windowsHide: true,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
  } catch (error) {
    const code = error instanceof Error && "code" in error && typeof error.code === "number" ? ` (exit ${error.code})` : "";
    throw new OperationError(`${command === "git" ? "Git" : "Power Platform CLI"} operation failed${code}. Check the selected directory, authentication, and access before retrying.`, 502);
  }
}

async function exists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function checkedDirectory(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new OperationError("Choose an absolute working-directory path.", 422);
  const actual = await realpath(path);
  if (!(await stat(actual)).isDirectory() || actual === parse(actual).root || actual === await realpath(homedir())) {
    throw new OperationError("Choose a dedicated working directory, not a drive or home directory.", 422);
  }
  return actual;
}

async function newDirectory(path: string): Promise<string> {
  if (!isAbsolute(path)) throw new OperationError("Choose an absolute working-directory path.", 422);
  const name = basename(path);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_. ()-]{0,99}$/.test(name) || /[. ]$/.test(name) ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw new OperationError("Choose a valid new working-directory name.", 422);
  }
  const parent = await realpath(dirname(resolve(path)));
  const home = await realpath(homedir());
  let current = parent;
  while (true) {
    if (current !== home && await exists(join(current, ".git"))) {
      throw new OperationError("Choose a directory outside an existing Git repository; nested repositories are not created.", 422);
    }
    const next = dirname(current);
    if (next === current) break;
    current = next;
  }
  const destination = join(parent, name);
  try { await mkdir(destination, { mode: 0o700 }); }
  catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EEXIST") {
      throw new OperationError("The working directory already exists. Choose a new directory; existing files are never overwritten.", 409);
    }
    throw error;
  }
  return destination;
}

async function ensureRepository(path: string, runner: Runner): Promise<void> {
  const home = await realpath(homedir());
  let current = path;
  while (true) {
    const git = join(current, ".git");
    if (current !== home && await exists(git)) {
      if (current !== path || !(await lstat(git)).isDirectory()) {
        throw new OperationError("Choose the repository root or a directory outside an existing repository. Git worktrees and nested working directories are not supported.", 422);
      }
      return;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  await runner("git", ["init", "--quiet"], path);
}

async function downloadedRoot(root: string, siteType: "traditional" | "spa"): Promise<string> {
  const candidates: string[] = [];
  async function visit(path: string, depth: number): Promise<void> {
    const entries = await readdir(path, { withFileTypes: true });
    if (entries.some(entry => entry.isFile() && (siteType === "traditional"
      ? /\.website\.yml$/i.test(entry.name)
      : /^(?:powerpages\.config\.json|package\.json)$/i.test(entry.name)))) candidates.push(path);
    if (depth === 0) for (const entry of entries) {
      if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith(".")) await visit(join(path, entry.name), 1);
    }
  }
  await visit(root, 0);
  if (candidates.length !== 1) {
    throw new OperationError("The download did not contain exactly one identifiable source root. Inspect the downloaded files; source completeness is not established.", 422);
  }
  return candidates[0]!;
}

export async function prepareWorkspace(input: WorkspaceInput, runner: Runner = run, pacPath?: string): Promise<{ directory: string; notice: string }> {
  if (input.kind === "existing") {
    const selected = await checkedDirectory(input.directory);
    await ensureRepository(selected, runner);
    return { directory: selected, notice: "Selected source is ready. Confirm it includes all relevant callers." };
  }
  const pac = input.kind === "site" ? pacPath ?? await toolPath("pac") : undefined;
  if (input.kind === "site" && !pac) {
    throw new OperationError("Install Power Platform CLI and sign in to the selected environment before downloading.", 422);
  }
  const destination = await newDirectory(input.directory);
  try {
    if (input.kind === "git") {
      await runner("git", ["clone", "--", input.remote, destination], dirname(destination));
      return { directory: destination, notice: "The repository was cloned. Submodules and external callers require separate review." };
    }
    if (!pac) throw new OperationError("Power Platform CLI is unavailable.", 422);
    const args = input.siteType === "traditional"
      ? ["pages", "download", "--environment", input.orgUrl, "--path", destination, "--webSiteId", input.siteId,
        "--modelVersion", input.dataModel === "standard" ? "1" : "2"]
      : ["pages", "download-code-site", "--environment", input.orgUrl, "--path", destination, "--webSiteId", input.siteId];
    await runner(pac, args, dirname(destination));
    const source = await downloadedRoot(destination, input.siteType);
    await ensureRepository(source, runner);
    return { directory: source, notice: "Downloaded site content is not proof that all callers or original SPA source are present." };
  } catch (error) {
    if (error instanceof OperationError) {
      throw new OperationError(`${error.message} The newly created working directory was retained for inspection; choose another path or remove it yourself before retrying.`, error.status);
    }
    throw error;
  }
}
