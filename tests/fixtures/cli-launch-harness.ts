import childProcess from "node:child_process";
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { promisify } from "node:util";

const fakeExec = () => { throw new Error("Unexpected callback-style subprocess"); };
Object.defineProperty(fakeExec, promisify.custom, { value: async (file: string, args: string[], options: {
  env?: NodeJS.ProcessEnv; windowsHide?: boolean; timeout?: number;
}) => {
  if (options.env?.MISSION_CONTROL_LAUNCH_URL) {
    console.error(`fixture-browser ${JSON.stringify({ file, args, url: options.env.MISSION_CONTROL_LAUNCH_URL,
      windowsHide: options.windowsHide, timeout: options.timeout })}`);
    if (process.env.CLI_FIXTURE_BROWSER_FAIL === "1") throw Object.assign(new Error("synthetic failure"), { code: "FIXTURE_FAILURE" });
  }
  return { stdout: "", stderr: "" };
} });
Object.defineProperty(childProcess, "execFile", { value: fakeExec, configurable: true, writable: true });
if (process.env.CLI_FIXTURE_CLOSE_FAIL === "1") {
  const createServer = http.createServer;
  const createFailingServer = (listener: (request: IncomingMessage, response: ServerResponse) => void) => {
    const server = createServer(listener);
    const close = server.close.bind(server);
    Object.defineProperty(server, "close", { value: (callback?: (error?: Error) => void) =>
      close(error => callback?.(error ?? new Error("synthetic close failure"))) });
    return server;
  };
  Object.defineProperty(http, "createServer", { value: createFailingServer, configurable: true, writable: true });
}
syncBuiltinESMExports();
Object.defineProperty(process, "platform", { value: process.env.CLI_FIXTURE_PLATFORM ?? process.platform, configurable: true });
process.argv = [process.execPath, "cli.ts", ...JSON.parse(process.env.CLI_FIXTURE_ARGS ?? "[]") as string[]];

let finish: ((code: number) => void) | undefined;
const exited = new Promise<number>(resolve => { finish = resolve; });
if (process.env.CLI_FIXTURE_SHUTDOWN === "1") {
  process.exit = ((code?: number) => { finish!(code ?? 0); }) as typeof process.exit;
}
await import("../../cli.ts");
if (process.env.CLI_FIXTURE_SHUTDOWN === "1" && process.listenerCount("SIGTERM")) {
  process.emit("SIGTERM");
  process.exitCode = await exited;
}
