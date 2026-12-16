import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { HostedApi, hostedStorageReady } from "../cockpit/hosted-api.ts";

const target = {
  id: "ea51f40a-adfd-4f4b-866d-aa88be962c30", tenantId: "c0f56810-af92-4cb7-9af9-bc70e08979a1",
  name: "Fixture", environment: "uat", orgUrl: "https://fixture.crm.dynamics.com",
  siteUrl: "https://fixture.powerappsportals.com", siteId: "e7438d5a-8d14-41c4-ab41-35c651a32e20",
  dataModel: "standard", role: "portalscope_target_fixture",
};
const settings = {
  PORTALSCOPE_LINKED_INGRESS: "required", PORT: "8080", PORTALSCOPE_ORIGIN: "https://pilot.example.test",
  PORTALSCOPE_PROFILE: "analysis", PORTALSCOPE_AUTHORIZATION: "application", PORTALSCOPE_RETENTION_DAYS: "10",
  PORTALSCOPE_DATAVERSE_CLIENT_ID: "064b27ea-b486-4551-943d-07bab4432bd1",
  PORTALSCOPE_DATAVERSE_CLIENT_SECRET: "synthetic-only", PORTALSCOPE_TARGETS: JSON.stringify([target]),
};

function environment(t: TestContext, overrides: Record<string, string | undefined> = {}) {
  for (const [key, value] of Object.entries({ ...settings, ...overrides })) {
    const previous = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    });
  }
}

const entrypoint = new URL("../tools/serve-hosted.mjs", import.meta.url);
const execute = promisify(execFile);

test("the hosted entrypoint refuses to bind without linked ingress, a valid port and a provisioned directory", async t => {
  const directory = await mkdtemp(resolve(".hosted-entrypoint-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "not-storage");
  await writeFile(file, "");
  await assert.rejects(hostedStorageReady(file), /pre-provisioned directory/);
  await assert.rejects(hostedStorageReady(join(directory, "absent")), { code: "ENOENT" });
  const cases: [string, Record<string, string | undefined>, RegExp][] = [
    ["ingress", { PORTALSCOPE_LINKED_INGRESS: undefined }, /Linked.*authentication/],
    ["fractional", { PORT: "1.5" }, /Invalid hosted HTTP port/],
    ["low", { PORT: "0" }, /Invalid hosted HTTP port/],
    ["high", { PORT: "65536" }, /Invalid hosted HTTP port/],
  ];
  for (const [scenario, overrides, message] of cases) {
    await t.test(scenario, async test => {
      environment(test, { PORTALSCOPE_DATA_DIR: directory, ...overrides });
      await assert.rejects(execute(process.execPath, [fileURLToPath(entrypoint)], { timeout: 30_000 }),
        { code: 1, stderr: message, stdout: "" });
    });
  }
});

test("the hosted entrypoint serves readiness locally and serializes retention work through shutdown", async t => {
  const directory = await mkdtemp(resolve(".hosted-entrypoint-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  environment(t, { PORTALSCOPE_DATA_DIR: directory, PORT: undefined });
  const expired = join(directory, "a".repeat(64));
  await mkdir(expired);
  await writeFile(join(expired, "created"), String(Date.now() - 11 * 86_400_000));
  t.mock.timers.enable({ apis: ["setInterval"] });
  const log = t.mock.method(console, "log", () => {});
  const error = t.mock.method(console, "error", () => {});
  const originalSweep = HostedApi.prototype.sweep;
  const originalStop = HostedApi.prototype.stop;
  let releaseSweep!: () => void;
  const sweeping = new Promise<void>(resolve => { releaseSweep = resolve; });
  let sweeps = 0;
  const sweep = t.mock.method(HostedApi.prototype, "sweep", async function (this: HostedApi) {
    if (++sweeps === 2) await sweeping;
    return originalSweep.call(this);
  });
  let finishStop!: () => void;
  const stopped = new Promise<void>(resolve => { finishStop = resolve; });
  const stop = t.mock.method(HostedApi.prototype, "stop", async function (this: HostedApi) {
    await originalStop.call(this);
    finishStop();
  });
  let server!: Server;
  let listening!: () => void;
  const readyToRequest = new Promise<void>(resolve => { listening = resolve; });
  const originalListen = Server.prototype.listen as (this: Server, port: number, host: string, callback: () => void) => Server;
  t.mock.method(Server.prototype, "listen", function (this: Server, port: number, host: string, callback: () => void) {
    assert.equal(port, 8080);
    assert.equal(host, "0.0.0.0");
    server = this;
    return originalListen.call(this, 0, "127.0.0.1", () => { callback(); listening(); });
  });
  const signals = ["SIGINT", "SIGTERM"] as const;
  const before = signals.map(signal => process.listeners(signal));
  const listener = (index: number) => process.listeners(signals[index]!).filter(handler => !before[index]!.includes(handler));
  t.after(async () => {
    releaseSweep();
    for (const [index, signal] of signals.entries()) for (const handler of listener(index)) process.off(signal, handler);
    if (server?.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });
  await import(entrypoint.href);
  await readyToRequest;
  assert.equal(log.mock.callCount(), 1);
  assert.deepEqual(await readdir(directory), [], "expired storage is swept before readiness");
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ready = await fetch(`${base}/health`);
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ready.json(), { status: "ready" });
  const post = await fetch(`${base}/health`, { method: "POST" });
  assert.equal(post.status, 401);
  await post.text();
  const state = await fetch(`${base}/api/hosted/state`);
  assert.equal(state.status, 401);
  await state.text();

  const interval = 15 * 60_000;
  const malformed = join(directory, "c".repeat(64));
  await mkdir(malformed);
  await writeFile(join(malformed, "created"), "invalid");
  t.mock.timers.tick(interval);
  t.mock.timers.tick(interval);
  assert.equal(sweep.mock.callCount(), 2, "one retention sweep stays in flight");
  releaseSweep();
  await assert.rejects(sweep.mock.calls[1]!.result!, /metadata is invalid/);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.ok(error.mock.calls.some(call => call.arguments[0] === "Hosted retention sweep failed. Check persistent storage."));
  await rm(malformed, { recursive: true });
  t.mock.timers.tick(interval);
  assert.equal(sweep.mock.callCount(), 3, "a failed sweep does not disable retention");

  for (const index of signals.keys()) assert.equal(listener(index).length, 1);
  const closed = once(server, "close");
  // Invoke the registered signal handler without delivering an OS-specific signal to the test process.
  (listener(1)[0] as () => void)();
  await Promise.all([closed, stopped, sweep.mock.calls[2]!.result]);
  assert.equal(stop.mock.callCount(), 1);
  t.mock.timers.tick(interval);
  assert.equal(sweep.mock.callCount(), 3, "shutdown clears the periodic sweep");
});

test("the hosted entrypoint reports shutdown failure and sets a failing exit status", async t => {
  const directory = await mkdtemp(resolve(".hosted-entrypoint-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  environment(t, { PORTALSCOPE_DATA_DIR: directory, PORT: undefined });
  const previousExitCode = process.exitCode;
  const error = t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  t.mock.method(HostedApi.prototype, "stop", async () => { throw new Error("sensitive shutdown failure"); });
  let server!: Server;
  let listening!: () => void;
  const ready = new Promise<void>(resolve => { listening = resolve; });
  const originalListen = Server.prototype.listen as (this: Server, port: number, host: string, callback: () => void) => Server;
  t.mock.method(Server.prototype, "listen", function (this: Server, _port: number, _host: string, callback: () => void) {
    server = this;
    return originalListen.call(this, 0, "127.0.0.1", () => { callback(); listening(); });
  });
  const signals = ["SIGINT", "SIGTERM"] as const;
  const before = signals.map(signal => process.listeners(signal));
  const listener = (index: number) => process.listeners(signals[index]!).filter(handler => !before[index]!.includes(handler));
  t.after(async () => {
    process.exitCode = previousExitCode;
    for (const [index, signal] of signals.entries()) for (const handler of listener(index)) process.off(signal, handler);
    if (server?.listening) await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
  });
  await import(`${entrypoint.href}?shutdown-failure`);
  await ready;
  const closed = once(server, "close");
  (listener(0)[0] as () => void)();
  await closed;
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(process.exitCode, 1);
  assert.deepEqual(error.mock.calls.map(call => call.arguments[0]), ["Hosted shutdown did not complete cleanly."]);
});
