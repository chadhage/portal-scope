import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

function runAzureCli(args, interactive) {
  const command = ["az", ...args].join(" ");
  const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", command], {
    encoding: "utf8",
    stdio: interactive ? "inherit" : ["ignore", "pipe", "pipe"],
    env: { ...process.env, AZURE_CORE_LOGIN_EXPERIENCE_V2: "off" },
    ...(interactive ? {} : { timeout: 60000 }),
  });
  if (result.error) {
    if (result.error.code === "ETIMEDOUT") throw new Error("Azure CLI session verification timed out. Check connectivity and retry.");
    throw new Error("Could not start Azure CLI. Check that it is installed and available on PATH.");
  }
  return result;
}

export function authenticate(run = runAzureCli) {
  console.log("Sign in with your work or school account. Complete any prompts in the account window.");
  const login = run(["login", "--allow-no-subscriptions", "--output", "none"], true);
  if (login.status !== 0) throw new Error("Azure CLI sign-in failed or was cancelled. Install Azure CLI if needed and retry.");

  const account = run(["account", "show", "--query", "user.type", "--output", "tsv"], false);
  if (account.status !== 0 || account.stdout?.trim() !== "user") {
    throw new Error("Azure CLI did not report a signed-in user account. Sign in with your work or school account and retry.");
  }
  const token = run(["account", "get-access-token", "--output", "none"], false);
  if (token.status !== 0) {
    const code = token.stderr?.match(/\bAADSTS\d{5,7}\b/)?.[0];
    throw new Error(`Azure CLI could not obtain a token for the signed-in account${code ? ` (${code})` : ""}. Check your organization's sign-in requirements and retry.`);
  }
  console.log("[OK] Azure CLI user session verified. Website access is checked separately.");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    if (process.platform !== "win32") throw new Error("Launcher authentication is supported on Windows only.");
    authenticate();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
