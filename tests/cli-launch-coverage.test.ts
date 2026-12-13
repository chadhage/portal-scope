import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { startCockpit } from "../cockpit/server.ts";

const execute = promisify(execFile);
const harness = join(process.cwd(), "tests", "fixtures", "cli-launch-harness.ts");

async function launch(args: string[], options: {
  platform?: string; fail?: boolean; shutdown?: boolean; closeFail?: boolean; dataDirectory?: string;
} = {}) {
  try {
    const result = await execute(process.execPath, [harness], { timeout: 30000, env: { ...process.env,
      CLI_FIXTURE_ARGS: JSON.stringify(args), CLI_FIXTURE_PLATFORM: options.platform ?? "win32",
      CLI_FIXTURE_BROWSER_FAIL: options.fail ? "1" : "0", CLI_FIXTURE_SHUTDOWN: options.shutdown ? "1" : "0",
      CLI_FIXTURE_CLOSE_FAIL: options.closeFail ? "1" : "0",
      ...(options.dataDirectory ? { COCKPIT_DATA_DIR: options.dataDirectory, PORT: "0" } : {}) } });
    return { ...result, code: 0 };
  } catch (error) {
    if (!(error instanceof Error) || !("stdout" in error) || !("stderr" in error) || !("code" in error)) throw error;
    return { stdout: String(error.stdout), stderr: String(error.stderr), code: error.code };
  }
}

test("reopening an authenticated instance respects ports and safely passes the private URL to the browser launcher", async () => {
  const root = await mkdtemp(join(process.cwd(), ".cli-launch-"));
  const previousAzureDirectory = process.env.AZURE_CONFIG_DIR;
  const server = await startCockpit({ root: process.cwd(), dataDirectory: root, port: 0, toolCapabilities: [] });
  try {
    const correctPort = new URL(server.origin).port;
    const wrongPort = String(Number(correctPort) === 65535 ? 65534 : Number(correctPort) + 1);
    const conflict = await launch(["serve", "--open", "--port", wrongPort, "--data-dir", root]);
    assert.equal(conflict.code, 1);
    assert.match(conflict.stderr, /already has an instance/);
    assert.doesNotMatch(conflict.stderr, /fixture-browser/);

    for (const args of [["open", "--data-dir", root], ["serve", "--open", "--port", correctPort, "--data-dir", root],
      ["serve", "--open", "--port", "0", "--data-dir", root]]) {
      const result = await launch(args);
      assert.equal(result.code, 0, result.stderr);
      assert.match(result.stdout, /Reopening PortalScope/);
      const line = result.stderr.split("\n").find(item => item.startsWith("fixture-browser "))!;
      const browser = JSON.parse(line.slice("fixture-browser ".length));
      assert.equal(browser.file, "powershell.exe");
      assert.equal(browser.url, `${server.origin}/#key=${server.accessKey}`);
      assert.equal(browser.windowsHide, true);
      assert.equal(browser.timeout, 10000);
      assert.ok(browser.args.some((arg: string) => arg.includes("$env:MISSION_CONTROL_LAUNCH_URL")));
      assert.ok(browser.args.every((arg: string) => !arg.includes(server.accessKey)));
    }

    const failed = await launch(["open", "--data-dir", root], { fail: true });
    assert.equal(failed.code, 0);
    assert.match(failed.stderr, /Could not open the default browser \(FIXTURE_FAILURE\)/);
    const unsupported = await launch(["open", "--data-dir", root], { platform: "linux" });
    assert.equal(unsupported.code, 0);
    assert.match(unsupported.stderr, /available on Windows only/);
    assert.doesNotMatch(unsupported.stderr, /fixture-browser/);
  } finally {
    await server.close();
    if (previousAzureDirectory === undefined) delete process.env.AZURE_CONFIG_DIR;
    else process.env.AZURE_CONFIG_DIR = previousAzureDirectory;
    await rm(root, { recursive: true, force: true });
  }
});

test("serve starts a private instance and gracefully shuts it down without a real browser", async () => {
  const root = await mkdtemp(join(process.cwd(), ".cli-launch-"));
  try {
    const result = await launch(["serve", "--port", "0", "--open", "--data-dir", root], { shutdown: true });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /PortalScope — Power Pages Column Inspector/);
    assert.match(result.stderr, /fixture-browser/);
    await assert.rejects(import("node:fs/promises").then(fs => fs.stat(join(root, "server.lock"))), /ENOENT/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("shutdown failure is reported and sets a nonzero exit status", async () => {
  const root = await mkdtemp(join(process.cwd(), ".cli-launch-"));
  try {
    const result = await launch(["serve", "--port", "0", "--data-dir", root], { shutdown: true, closeFail: true });
    assert.equal(result.code, 1, result.stderr);
    assert.match(result.stderr, /synthetic close failure/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("the default command honors its environment data directory and does not launch a browser", async () => {
  const root = await mkdtemp(join(process.cwd(), ".cli-launch-"));
  try {
    const result = await launch([], { shutdown: true, dataDirectory: root });
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /PortalScope — Power Pages Column Inspector/);
    assert.ok(result.stdout.includes(`Private mission data: ${root}`));
    assert.doesNotMatch(result.stderr, /fixture-browser/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
