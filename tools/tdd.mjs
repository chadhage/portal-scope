import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from "node:fs";
import { join, resolve, relative } from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";

const [stage, phase, ...tests] = process.argv.slice(2);
if (!stage || !["red", "green"].includes(phase) || !tests.length) {
  throw new Error("Usage: npm run tdd -- <stage> <red|green> tests/<name>.test.ts ...");
}
if (!/^[a-z0-9-]+$/.test(stage)) throw new Error("Invalid stage");
const root = resolve("evidence", "tdd");
mkdirSync(root, { recursive: true });
const filename = join(root, `${stage}.${phase}.log`);
if (existsSync(filename)) throw new Error(`TDD evidence is append-only: ${filename}`);
const startedAt = new Date().toISOString();
const args = ["--test", "--test-reporter=tap", ...tests];
const result = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, NO_COLOR: "1" } });
const output = (result.stdout ?? "") + (result.stderr ?? "") + (result.error ? String(result.error) : "");
const workspace = realpathSync(".");
// TAP can include both escaped Windows paths and file URLs for the same failure.
const log = [pathToFileURL(workspace).href, JSON.stringify(workspace).slice(1, -1), workspace]
  .reduce((text, path) => text.replaceAll(path, "<workspace>"), output);
process.stdout.write(log);
writeFileSync(filename, log);
const digest = value => createHash("sha256").update(value).digest("hex");
const git = spawnSync("git", ["--no-pager", "rev-parse", "HEAD"], { encoding: "utf8" });
const index = join(root, "history.json");
const history = existsSync(index) ? JSON.parse(readFileSync(index, "utf8")) : [];
history.push({
  stage, phase, startedAt, completedAt: new Date().toISOString(),
  command: [process.execPath, ...args], exitCode: result.status,
  gitCommit: git.status === 0 ? git.stdout.trim() : null,
  gitWarning: git.status === 0 ? null : "No git repository/commit; live verdict must remain NO-GO.",
  node: process.version, log: relative(resolve("."), filename), sha256: digest(log),
  tests: tests.map(path => ({ path, sha256: digest(readFileSync(path)) })),
});
writeFileSync(index, JSON.stringify(history, null, 2) + "\n");
const expected = phase === "red" ? result.status !== 0 && result.status !== null : result.status === 0;
if (!expected) {
  console.error(`Unexpected ${phase} outcome. Evidence retained.`);
  process.exitCode = 1;
}
