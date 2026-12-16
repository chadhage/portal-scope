import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { access, copyFile, mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

test("Windows preflight and setup report missing dependencies and verify installation", { skip: process.platform !== "win32" }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-setup-test-"));
  try {
    await mkdir(join(directory, "tools"));
    await mkdir(join(directory, "node_modules", "@playwright", "test"), { recursive: true });
    await mkdir(join(directory, "dist", "ui"), { recursive: true });
    await copyFile(resolve("tools", "setup.mjs"), join(directory, "tools", "setup.mjs"));
    await writeFile(join(directory, "npm.cmd"), [
      "@echo off",
      'if "%~1"=="--version" goto version',
      'if "%~1"=="ls" goto list',
      'if "%~1"=="ci" goto install',
      'if "%~1"=="run" if "%~2"=="build" goto build',
      "exit /b 77",
      ":version",
      "echo 10.0.0",
      "exit /b 0",
      ":list",
      'if not exist ".ci-done" if not "%PREFLIGHT_LS_EXIT%"=="0" exit /b %PREFLIGHT_LS_EXIT%',
      "echo %CD%",
      "echo %CD%\\node_modules\\@playwright\\test",
      "exit /b 0",
      ":install",
      'if "%PREFLIGHT_CI_EXIT%"=="2" echo npm error code UNABLE_TO_GET_ISSUER_CERT_LOCALLY 1>&2',
      'if "%PREFLIGHT_CI_EXIT%"=="2" echo npm error request to https://example.invalid/package.tgz?sig=example-signature failed 1>&2',
      'if not "%PREFLIGHT_CI_EXIT%"=="0" exit /b %PREFLIGHT_CI_EXIT%',
      "echo done>.ci-done",
      'if "%PREFLIGHT_CORRUPT_AFTER_CI%"=="1" echo {}>node_modules\\.package-lock.json',
      "exit /b 0",
      ":build",
      'if not "%PREFLIGHT_BUILD_EXIT%"=="0" exit /b %PREFLIGHT_BUILD_EXIT%',
      "echo done>.build-done",
      "exit /b 0",
      "",
    ].join("\r\n"));
    const manifest = { name: "setup-test", version: "1.0.0", dependencies: { "@playwright/test": "1.0.0" } };
    const packageEntry = { version: "1.0.0" };
    await writeFile(join(directory, "package.json"), JSON.stringify(manifest));
    await writeFile(join(directory, "package-lock.json"), JSON.stringify({ packages: { "": manifest, "node_modules/@playwright/test": packageEntry } }));
    await writeFile(join(directory, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/@playwright/test": packageEntry } }));
    await writeFile(join(directory, "dist", "ui", "index.html"), "");
    await writeFile(join(directory, "chromium.exe"), "");
    await writeFile(join(directory, "node_modules", "@playwright", "test", "package.json"),
      JSON.stringify({ name: "@playwright/test", type: "module", exports: "./index.mjs" }));
    await writeFile(join(directory, "node_modules", "@playwright", "test", "index.mjs"),
      'export const chromium = { executablePath: () => "chromium.exe", launch: async () => ({ close: async () => {} }) };');

    function run(treeExit: number, checkOnly = true, ciExit = 0, buildExit = 0, corruptAfterCi = false) {
      return spawnSync(process.execPath, ["tools\\setup.mjs", ...(checkOnly ? ["--check"] : [])], {
        cwd: directory, encoding: "utf8",
        env: { ...process.env, PREFLIGHT_LS_EXIT: String(treeExit), PREFLIGHT_CI_EXIT: String(ciExit),
          PREFLIGHT_BUILD_EXIT: String(buildExit), PREFLIGHT_CORRUPT_AFTER_CI: corruptAfterCi ? "1" : "0" },
      });
    }
    const ready = run(0);
    assert.equal(ready.status, 0, ready.stderr);
    assert.match(ready.stdout, /\[OK\] npm dependencies and installed lockfile/);
    assert.match(ready.stdout, /\[OK\] Playwright Chromium launches/);
    assert.match(ready.stdout, /did not start PortalScope/);

    await writeFile(join(directory, "node_modules", ".package-lock.json"), JSON.stringify({ packages: {} }));
    const mismatch = run(0);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stdout, /Installed dependency metadata does not match/);
    await writeFile(join(directory, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/@playwright/test": packageEntry } }));

    const missing = run(1);
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /\[SETUP NEEDED\] The npm dependency tree/);
    assert.match(missing.stdout, /\[NOT CHECKED\] Playwright Chromium/);
    await assert.rejects(access(join(directory, ".ci-done")), { code: "ENOENT" });

    const failed = run(1, false, 1);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /Dependency installation failed/);
    await assert.rejects(access(join(directory, ".build-done")), { code: "ENOENT" });

    const tlsFailure = run(1, false, 2);
    assert.equal(tlsFailure.status, 1);
    assert.match(tlsFailure.stderr, /npm could not validate the download certificate/);
    assert.match(tlsFailure.stderr, /NODE_USE_SYSTEM_CA/);
    assert.doesNotMatch(tlsFailure.stderr, /example-signature/);
    await assert.rejects(access(join(directory, ".build-done")), { code: "ENOENT" });

    const invalidInstall = run(1, false, 0, 0, true);
    assert.equal(invalidInstall.status, 1, invalidInstall.stderr);
    assert.match(invalidInstall.stderr, /Dependency verification failed after installation/);
    await assert.rejects(access(join(directory, ".build-done")), { code: "ENOENT" });
    await unlink(join(directory, ".ci-done"));
    await writeFile(join(directory, "node_modules", ".package-lock.json"), JSON.stringify({ packages: { "node_modules/@playwright/test": packageEntry } }));
    const failedBuild = run(0, false, 0, 1);
    assert.equal(failedBuild.status, 1);
    assert.match(failedBuild.stderr, /The build failed/);
    assert.doesNotMatch(failedBuild.stdout, /Core setup is ready/);
    await assert.rejects(access(join(directory, ".build-done")), { code: "ENOENT" });

    const installed = run(1, false);
    assert.equal(installed.status, 0, installed.stderr);
    assert.match(installed.stdout, /npm dependencies verified after installation/);
    assert.match(installed.stdout, /Core setup is ready for local synthetic training/);
    await access(join(directory, ".build-done"));

    await unlink(join(directory, "chromium.exe"));
    const optional = run(0);
    assert.equal(optional.status, 0, optional.stderr);
    assert.match(optional.stdout, /\[OPTIONAL\] Playwright Chromium is not installed/);
    assert.match(optional.stdout, /ready for local synthetic training/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
