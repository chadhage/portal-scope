import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { z } from "zod";
import { Engine, evidenceFor } from "./cockpit/engine.ts";
import { Store, defaultDataDirectory } from "./cockpit/store.ts";
import { startCockpit } from "./cockpit/server.ts";
import { sha256 } from "./cockpit/source.ts";
import { missionSchema, redact } from "./cockpit/types.ts";

async function main(): Promise<void> {
  const [command = "serve", ...args] = process.argv.slice(2);
  if (command === "serve") {
    const { values } = parseArgs({ args, options: { port: { type: "string" }, "data-dir": { type: "string" }, open: { type: "boolean" } } });
    const port = values.port === undefined ? undefined : z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().min(0).max(65535)).parse(values.port);
    const cockpit = await startCockpit({
      root: resolve("."), ...(port !== undefined ? { port } : {}),
      ...(values["data-dir"] ? { dataDirectory: values["data-dir"] } : {}),
    });
    const launchUrl = `${cockpit.origin}/#${new URLSearchParams({ key: cockpit.accessKey })}`;
    console.log(`Power Pages Mission Control\n${launchUrl}\nPrivate mission data: ${cockpit.store.directory}\nKeep the local access key private.`);
    const shutdown = () => { void cockpit.close().then(() => process.exit(0), error => { console.error(redact(String(error))); process.exit(1); }); };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
    if (values.open) {
      if (process.platform !== "win32") {
        console.warn("Automatic browser launch is available on Windows only. Open the private URL above.");
      } else {
        try {
          await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference = 'Stop'; $url = $env:MISSION_CONTROL_LAUNCH_URL; Remove-Item Env:MISSION_CONTROL_LAUNCH_URL; Start-Process -FilePath $url"],
            { env: { ...process.env, MISSION_CONTROL_LAUNCH_URL: launchUrl }, windowsHide: true, timeout: 10000 });
        } catch (error) {
          const detail = error instanceof Error && "code" in error ? ` (${error.code})` : "";
          console.warn(`Could not open the default browser${detail}. Open the private URL above.`);
        }
      }
    }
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
  throw new Error("Usage: npm run kit -- <serve|demo|verify>");
}
await main().catch((error: unknown) => { console.error(redact(error instanceof Error ? error.message : String(error))); process.exitCode = 1; });
