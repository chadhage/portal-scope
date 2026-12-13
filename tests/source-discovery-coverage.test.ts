import { test } from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

test("tool and Git discovery distinguish absent commands from unexpected failures", async () => {
  const original = childProcess.execFile;
  const pacPath = process.env.PAC_PATH;
  let result: { stdout: string } | Error = { stdout: "" };
  const fake = () => { throw new Error("Unexpected callback-style subprocess"); };
  Object.defineProperty(fake, promisify.custom, { value: async () => {
    if (result instanceof Error) throw result;
    return { ...result, stderr: "" };
  } });
  Object.defineProperty(childProcess, "execFile", { value: fake, configurable: true, writable: true });
  syncBuiltinESMExports();
  delete process.env.PAC_PATH;
  try {
    const { capabilities, toolPath, gitCommit } = await import("../cockpit/source.ts");
    result = { stdout: "  C:\\tools\\az.exe \r\n" };
    assert.equal(await toolPath("az"), "C:\\tools\\az.exe");
    const available = await capabilities();
    assert.ok(available.every(tool => tool.available && tool.detail === "C:\\tools\\az.exe"));
    result = { stdout: "  \r\n" };
    assert.equal(await toolPath("az"), undefined);
    assert.ok((await capabilities()).every(tool => !tool.available));
    for (const code of [1, "ENOENT"] as const) {
      result = Object.assign(new Error("not installed"), { code });
      assert.equal(await toolPath("pac"), undefined);
    }
    for (const code of [128, "ENOENT"] as const) {
      result = Object.assign(new Error("not a checkout"), { code });
      assert.equal(await gitCommit("."), null);
    }
    result = { stdout: " abc123 \n" };
    assert.equal(await gitCommit("."), "abc123");
    result = Object.assign(new Error("unexpected failure"), { code: "EACCES" });
    await assert.rejects(toolPath("az"), /unexpected failure/);
    await assert.rejects(gitCommit("."), /unexpected failure/);
    result = new Error("unexpected failure without code");
    await assert.rejects(toolPath("az"), /unexpected failure/);
    await assert.rejects(gitCommit("."), /unexpected failure/);
  } finally {
    Object.defineProperty(childProcess, "execFile", { value: original, configurable: true, writable: true });
    syncBuiltinESMExports();
    if (pacPath === undefined) delete process.env.PAC_PATH; else process.env.PAC_PATH = pacPath;
  }
});
