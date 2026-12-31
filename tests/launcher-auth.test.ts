import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

async function runAuth(options: { login?: number; account?: number; userType?: string; token?: number } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-auth-"));
  const log = join(directory, "calls.txt");
  const profileLog = join(directory, "profiles.txt");
  const profile = join(directory, "cli-profile");
  try {
    await writeFile(join(directory, "az.cmd"), [
      "@echo off",
      '>> "%AUTH_TEST_LOG%" echo %*',
      '>> "%AUTH_TEST_PROFILE_LOG%" echo %AZURE_CONFIG_DIR%^|%AZURE_CORE_LOGIN_EXPERIENCE_V2%',
      'if "%~1"=="login" exit /b %AUTH_TEST_LOGIN%',
      'if "%~2"=="show" (echo %AUTH_TEST_TYPE% & exit /b %AUTH_TEST_ACCOUNT%)',
      'if "%~2"=="get-access-token" (echo fixture-token-must-not-be-printed & echo AADSTS53000 private-details 1>&2 & exit /b %AUTH_TEST_TOKEN%)',
      "exit /b 99",
    ].join("\r\n"));
    const result = spawnSync(process.execPath, [resolve("tools", "authenticate.mjs")], {
      encoding: "utf8", timeout: 30000,
      env: { ...process.env, PATH: `${directory};${process.env.PATH ?? ""}`, AZURE_CONFIG_DIR: profile,
        AUTH_TEST_LOG: log, AUTH_TEST_PROFILE_LOG: profileLog,
        AUTH_TEST_LOGIN: String(options.login ?? 0), AUTH_TEST_ACCOUNT: String(options.account ?? 0),
        AUTH_TEST_TYPE: options.userType ?? "user", AUTH_TEST_TOKEN: String(options.token ?? 0) },
    });
    const calls = await readFile(log, "utf8");
    const profiles = await readFile(profileLog, "utf8");
    return { result, calls, profiles, profile };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("launcher sign-in verifies a user session and never prints the token", { skip: process.platform !== "win32" }, async () => {
  const { result, calls, profiles, profile } = await runAuth();
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.deepEqual(calls.trim().split(/\r?\n/), [
    "login --allow-no-subscriptions --output none",
    "account show --query user.type --output tsv",
    "account get-access-token --output none",
  ]);
  assert.deepEqual(profiles.trim().split(/\r?\n/), Array(3).fill(`${profile}|off`));
  assert.match(result.stdout, /session verified/i);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-token/);
});

test("launcher refuses failed sign-in, non-user accounts and token failures", { skip: process.platform !== "win32" }, async () => {
  for (const [options, expected, lastCall] of [
    [{ login: 1 }, /sign-in failed or was cancelled/i, "login"],
    [{ account: 1 }, /did not report a signed-in user/i, "account show"],
    [{ userType: "servicePrincipal" }, /did not report a signed-in user/i, "account show"],
    [{ token: 1 }, /could not obtain a token/i, "account get-access-token"],
  ] as const) {
    const { result, calls } = await runAuth(options);
    assert.equal(result.status, 1);
    assert.match(result.stderr, expected);
    assert.ok(calls.trim().split(/\r?\n/).at(-1)?.startsWith(lastCall));
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-token/);
    assert.doesNotMatch(result.stderr, /private-details/);
    if ("token" in options) assert.match(result.stderr, /AADSTS53000/);
  }
});
