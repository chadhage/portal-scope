import { spawnSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

function npm(command, quiet = false) {
  const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", `npm.cmd ${command}`], {
    stdio: quiet ? "pipe" : "inherit", encoding: "utf8", windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`npm ${command} was interrupted.`);
  return result;
}

async function dependenciesReady() {
  const tree = npm("ls --all --parseable", true);
  if (tree.status !== 0) return { ready: false, reason: "The npm dependency tree is missing or invalid. Run npm ls --all for details." };
  let manifest;
  let required;
  let installed;
  try {
    manifest = JSON.parse(await readFile("package.json", "utf8"));
    required = JSON.parse(await readFile("package-lock.json", "utf8"));
    installed = JSON.parse(await readFile("node_modules/.package-lock.json", "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return { ready: false, reason: "The package manifest or a dependency lockfile is missing." };
    if (error instanceof SyntaxError) return { ready: false, reason: "The package manifest or a dependency lockfile contains invalid JSON." };
    throw error;
  }
  if (!required.packages?.[""] || !installed.packages || typeof installed.packages !== "object") {
    return { ready: false, reason: "The project or installed dependency lockfile has an invalid format." };
  }
  const root = required.packages[""];
  if (["name", "version", "dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].some(key =>
    !isDeepStrictEqual(manifest[key], root[key]))) {
    return { ready: false, reason: "package.json does not match package-lock.json." };
  }
  for (const path of tree.stdout.split(/\r?\n/).filter(Boolean)) {
    const key = relative(process.cwd(), path).replaceAll("\\", "/");
    if (key && (!installed.packages[key] || !required.packages[key])) {
      return { ready: false, reason: "Installed dependency metadata does not match package-lock.json." };
    }
  }
  for (const [path, entry] of Object.entries(installed.packages)) {
    const expected = required.packages[path];
    if (!expected || !entry || ["version", "resolved", "integrity", "link"].some(key => entry[key] !== expected[key])) {
      return { ready: false, reason: "Installed dependency metadata does not match package-lock.json." };
    }
  }
  return { ready: true };
}

async function browserReady() {
  const { chromium } = await import("@playwright/test");
  try {
    await access(chromium.executablePath());
  } catch (error) {
    if (error.code === "ENOENT") return { ready: false, missing: true, reason: "Playwright Chromium is not installed." };
    throw error;
  }
  try {
    const browser = await chromium.launch({ headless: true, timeout: 15000 });
    await browser.close();
    return { ready: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ready: false, missing: message.includes("Executable doesn't exist"), reason: `Chromium could not start: ${message}` };
  }
}

async function check() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  const nodeReady = (major === 22 && minor >= 18) || major >= 24;
  console.log(`[${nodeReady ? "OK" : "REQUIRED"}] Node.js ${process.versions.node}${nodeReady ? "" : ": install Node.js 24 LTS or supported Node.js 22 (22.18+)."}`);
  const version = npm("--version", true);
  const npmReady = version.status === 0;
  console.log(npmReady ? `[OK] npm ${version.stdout.trim()}` : "[REQUIRED] npm could not run. Repair or reinstall Node.js with npm.");
  if (!nodeReady || !npmReady) return { ready: false };

  const dependencies = await dependenciesReady();
  console.log(dependencies.ready ? "[OK] npm dependencies and installed lockfile" : `[SETUP NEEDED] ${dependencies.reason}`);
  let browser;
  if (dependencies.ready) {
    browser = await browserReady();
    console.log(browser.ready ? "[OK] Playwright Chromium launches" : `[OPTIONAL] ${browser.reason}`);
  } else {
    console.log("[NOT CHECKED] Playwright Chromium requires the npm dependencies first.");
  }
  let buildReady = false;
  try { await access(resolve("dist", "ui", "index.html")); buildReady = true; }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  console.log(buildReady ? "[OK] UI build exists (freshness not checked)" : "[SETUP NEEDED] UI build is missing.");
  console.log("[NOT CHECKED] Network access and the default browser are not verified.");
  console.log("[NOT CHECKED] Live Dataverse access, credentials, site source, and authorization must be verified separately.");
  return { ready: dependencies.ready && buildReady, dependencies, browser };
}

async function main() {
  if (process.platform !== "win32") throw new Error("This setup script is for Windows. See the manual setup instructions for other platforms.");
  if (process.argv.slice(2).some(arg => arg !== "--check") || process.argv.length > 3) {
    throw new Error("Usage: node tools\\setup.mjs [--check]");
  }
  const checkOnly = process.argv[2] === "--check";
  console.log("PortalScope local preflight");
  const initial = await check();
  if (checkOnly) {
    if (!initial.ready) {
      console.error("Core setup is incomplete. Run Start PortalScope.cmd without --check to install and build.");
      process.exitCode = 1;
    } else {
      console.log("Core prerequisites are ready for local synthetic training. This check did not start PortalScope.");
    }
    return;
  }
  if (!initial.dependencies) throw new Error("Resolve the required Node.js and npm issues above before setup.");

  if (!initial.dependencies.ready) {
    console.log("Installing locked npm dependencies. This replaces the existing node_modules directory.");
    const install = npm("ci --include=dev --no-audit --no-fund", true);
    if (install.stdout) process.stdout.write(install.stdout);
    if (install.stderr) process.stderr.write(install.stderr.replace(/(https?:\/\/[^\s"'?]+)\?[^\s"']+/g, "$1?[redacted]"));
    if (install.status !== 0) {
      if (/\b(?:UNABLE_TO_GET_ISSUER_CERT_LOCALLY|UNABLE_TO_VERIFY_LEAF_SIGNATURE|SELF_SIGNED_CERT_IN_CHAIN|DEPTH_ZERO_SELF_SIGNED_CERT)\b/.test(install.stderr)) {
        throw new Error("Dependency installation failed: npm could not validate the download certificate. If IT already trusts your organization's CA in Windows, retry from PowerShell with $env:NODE_USE_SYSTEM_CA = '1' (Node.js 24.6+ or 22.19+). Otherwise, ask IT to verify the certificate chain and approve access to the package feed and its download host. Keep TLS verification enabled.");
      }
      throw new Error("Dependency installation failed. Check npm registry access and the errors above.");
    }
    const installed = await dependenciesReady();
    if (!installed.ready) throw new Error(`Dependency verification failed after installation: ${installed.reason}`);
    console.log("[OK] npm dependencies verified after installation");
  }

  console.log("Building PortalScope...");
  if (npm("run build").status !== 0) throw new Error("The build failed. Review the errors above.");
  console.log("[OK] PortalScope build completed");

  let browser = initial.dependencies.ready ? initial.browser : await browserReady();
  if (browser && !browser.ready && browser.missing) {
    console.log("Installing Chromium for optional browser verification...");
    if (npm("run browsers:install").status !== 0) {
      console.warn("[OPTIONAL] Chromium installation failed. Local synthetic training remains available.");
    }
    browser = await browserReady();
  }
  if (!browser?.ready) {
    console.warn(`[OPTIONAL] Browser verification is unavailable. ${browser?.reason ?? "Chromium was not checked."}`);
    console.warn("Run npm run browsers:install and rerun the check after resolving the issue.");
  } else {
    console.log("[OK] Playwright Chromium launches");
  }
  console.log("Core setup is ready for local synthetic training. Live access and authorization are not verified.");
}

await main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
