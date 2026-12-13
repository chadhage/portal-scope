import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { z } from "zod";
import { Engine, evidenceFor } from "./cockpit/engine.ts";
import { Store, defaultDataDirectory } from "./cockpit/store.ts";
import { runningCockpit, startCockpit } from "./cockpit/server.ts";
import { sha256 } from "./cockpit/source.ts";
import { missionSchema, redact } from "./cockpit/types.ts";
import {
  observationBindingSchema, sourceBindingSchema, validateSourceProvenance, validateSupplementalObservation,
} from "./cockpit/provenance.ts";

async function openBrowser(launchUrl: string): Promise<void> {
  if (process.platform !== "win32") {
    console.warn("Automatic browser launch is available on Windows only. Open the private URL above.");
    return;
  }
  try {
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$ErrorActionPreference = 'Stop'; $url = $env:MISSION_CONTROL_LAUNCH_URL; Remove-Item Env:MISSION_CONTROL_LAUNCH_URL; Start-Process -FilePath $url"],
      { env: { ...process.env, MISSION_CONTROL_LAUNCH_URL: launchUrl }, windowsHide: true, timeout: 10000 });
  } catch (error) {
    const detail = error instanceof Error && "code" in error ? ` (${error.code})` : "";
    console.warn(`Could not open the default browser${detail}. Open the private URL above.`);
  }
}

async function main(): Promise<void> {
  const [command = "serve", ...args] = process.argv.slice(2);
  if (command === "serve" || command === "open") {
    const { values } = parseArgs({ args, options: { port: { type: "string" }, "data-dir": { type: "string" }, open: { type: "boolean" } } });
    if (command === "open" && (values.port !== undefined || values.open !== undefined)) {
      throw new Error("Usage: npm run kit -- open [--data-dir <private-state-directory>]");
    }
    const port = values.port === undefined ? undefined : z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(65535)).parse(values.port);
    const directory = new Store(values["data-dir"] ?? process.env.COCKPIT_DATA_DIR ?? defaultDataDirectory(resolve("."))).directory;
    if (command === "open" || values.open) {
      const running = await runningCockpit(directory);
      if (running) {
        if (port !== undefined && port !== 0 && new URL(running.origin).port !== String(port)) {
          throw new Error(`This data directory already has an instance on ${running.origin}. Reopen it with npm run kit -- open or stop its launcher before changing ports.`);
        }
        console.log(`Reopening PortalScope\n${running.launchUrl}\nPrivate mission data: ${directory}\nKeep the local access key private.`);
        await openBrowser(running.launchUrl);
        return;
      }
      if (command === "open") throw new Error("No running PortalScope instance was found in this data directory. Start its launcher, or supply the same --data-dir used to start it.");
    }
    const cockpit = await startCockpit({
      root: resolve("."), ...(port !== undefined ? { port } : {}),
      dataDirectory: directory,
    });
    const launchUrl = `${cockpit.origin}/#${new URLSearchParams({ key: cockpit.accessKey })}`;
    console.log(`PortalScope — Power Pages Column Inspector\n${launchUrl}\nPrivate mission data: ${cockpit.store.directory}\nKeep the local access key private.`);
    const shutdown = () => { void cockpit.close().then(() => process.exit(0), error => { console.error(redact(String(error))); process.exit(1); }); };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    if (values.open) await openBrowser(launchUrl);
    return;
  }
  if (command === "demo") {
    const store = new Store(defaultDataDirectory(resolve(".")));
    await store.initialize();
    const engine = new Engine(store);
    const created = await engine.create();
    const planned = await engine.wait(created.id);
    if (planned.status !== "READY" || !planned.plan) throw new Error(`Synthetic plan failed: ${JSON.stringify(planned.plan?.exceptions ?? planned.error)}`);
    await engine.approve(planned.id, planned.plan.hash, true);
    const verified = await engine.wait(planned.id);
    console.log(JSON.stringify(evidenceFor(verified), null, 2));
    if (verified.status !== "VERIFIED") process.exitCode = 1;
    return;
  }
  if (command === "provenance-check" || command === "observation-check") {
    if (args.length !== 2) throw new Error(`Usage: npm run kit -- ${command} <expected-binding.json> <candidate.json>`);
    const expected: unknown = JSON.parse(await readFile(resolve(args[0]!), "utf8"));
    const candidate: unknown = JSON.parse(await readFile(resolve(args[1]!), "utf8"));
    if (command === "provenance-check") {
      const result = validateSourceProvenance(candidate, sourceBindingSchema.parse(expected));
      console.log(JSON.stringify({ format: "portalscope/provenance-intake/v1", result: result ?? null,
        notice: "Expected binding is caller-supplied. This is local declaration validation, not deployed-release proof, approval, or platform attestation." }, null, 2));
      if (!result || result.status === "MISMATCH") process.exitCode = 1;
    } else {
      const result = validateSupplementalObservation(candidate, observationBindingSchema.parse(expected));
      console.log(JSON.stringify({ format: "portalscope/observation-intake/v1", result,
        notice: "Expected behavior binding is caller-supplied. Supplemental observations do not resolve static unknowns or prove unvisited branches." }, null, 2));
    }
    return;
  }
  if (command === "verify") {
    if (args.length !== 1) throw new Error("Usage: npm run verify-evidence -- <downloaded-evidence.json>");
    const report = z.object({
      format: z.literal("power-pages-cockpit/v1"), mission: z.unknown(), limitations: z.array(z.string()),
      integrity: z.object({ algorithm: z.literal("SHA-256"), sha256: z.string().regex(/^[a-f0-9]{64}$/) }),
    }).strict().parse(JSON.parse(await readFile(resolve(args[0]!), "utf8")) as unknown);
    const { integrity, ...content } = report;
    if (sha256(JSON.stringify(content)) !== integrity.sha256) throw new Error("Evidence integrity check failed.");
    const mission = missionSchema.parse(report.mission);
    console.log(JSON.stringify({ integrity: "verified", mode: mission.mode, mission: mission.id,
      notice: "This verifies file integrity only, not the current environment or an independent deployment attestation." }, null, 2));
    return;
  }
  throw new Error("Usage: npm run kit -- <serve|open|demo|verify|provenance-check|observation-check>");
}
await main().catch((error: unknown) => { console.error(redact(error instanceof Error ? error.message : String(error))); process.exitCode = 1; });
