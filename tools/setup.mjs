import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

function npm(command) {
  const result = spawnSync(process.env.ComSpec ?? "cmd.exe", ["/d", "/c", `npm.cmd ${command}`], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status === null) throw new Error(`npm ${command} was interrupted.`);
  return result.status;
}

function prepare() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (!((major === 22 && minor >= 18) || major >= 24)) {
    throw new Error(`Node.js ${process.versions.node} is not supported. Install Node.js 24 LTS or a supported Node.js 22 release (22.18+) from https://nodejs.org/en/download.`);
  }

  const signature = createHash("sha256")
    .update(readFileSync("package.json"))
    .update(readFileSync("package-lock.json"))
    .update(`${process.arch}:${process.versions.modules}`)
    .digest("hex");
  const stamp = join("node_modules", ".mission-control-setup");
  let installed;
  try { installed = readFileSync(stamp, "utf8"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (installed !== signature) {
    console.log("Installing project dependencies. The first setup may take a few minutes.");
    if (npm("ci --include=dev --no-audit --no-fund") !== 0) {
      throw new Error("Dependency setup failed. Check that Node.js with npm is installed and that your network allows access to the configured npm registry.");
    }
    writeFileSync(stamp, signature);
  }

  console.log("Building Mission Control...");
  if (npm("run build") !== 0) throw new Error("The build failed. Review the errors above before starting Mission Control again.");

  console.log("Checking Chromium for browser verification...");
  if (npm("run browsers:install") !== 0) {
    console.warn("Chromium setup failed. You can still open the cockpit and try synthetic training. Browser verification will be unavailable if Chromium is missing. Rerun the launcher when the download is available.");
  }
}

try { prepare(); }
catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
