import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { HostedApi } from "../cockpit/hosted-api.ts";
import { HostedAuthorization } from "../cockpit/hosted-auth.ts";
import { inviteRole, loadHostedConfig } from "../cockpit/hosted-config.ts";
import { HostedRuntime } from "../cockpit/hosted-runtime.ts";
import { Engine } from "../cockpit/engine.ts";
import { Runtime } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { journeySchema } from "../cockpit/types.ts";
import type { Mission } from "../cockpit/types.ts";

const origin = "https://pilot.example.test";
const tenantId = "c0f56810-af92-4cb7-9af9-bc70e08979a1";
const target = { id: "e27c09dc-08dd-4455-ac17-14dbd08a9fb0", tenantId, name: "Contoso pilot", environment: "uat",
  orgUrl: "https://contoso.crm.dynamics.com", siteUrl: "https://contoso.powerappsportals.com",
  siteId: "b80ddf9e-d596-45fd-b333-cc29eab6bc7b", dataModel: "enhanced", role: "portalscope_target_contoso" };

const config = (directory: string, options: Record<string, string> = {}) => loadHostedConfig({
  PORTALSCOPE_ORIGIN: origin, PORTALSCOPE_DATA_DIR: directory, PORTALSCOPE_PROFILE: "analysis", PORTALSCOPE_AUTHORIZATION: "application",
  PORTALSCOPE_DATAVERSE_CLIENT_ID: "064b27ea-b486-4551-943d-07bab4432bd1", PORTALSCOPE_DATAVERSE_CLIENT_SECRET: "test-only-not-a-credential",
  PORTALSCOPE_TARGETS: JSON.stringify([target]), ...options,
});
const principal = (userId: string, roles: string[], identityProvider = "aad") =>
  Buffer.from(JSON.stringify({ identityProvider, userId, userRoles: roles, userDetails: "same@example.test" })).toString("base64");
const unusedDirectory = resolve(".hosted-api-unused");
const operator = principal("operator", [inviteRole, target.role]);
const workspace = (root: string, owner = "operator") => join(root, createHash("sha256").update(owner).digest("hex"));
const noNetwork: typeof fetch = async () => { throw new Error("Unexpected external request"); };

async function listen(cleanups: (() => Promise<void>)[], api: HostedApi, handle?: (request: IncomingMessage) => void) {
  const server = createServer((request, response) => {
    handle?.(request);
    void api.listen(request, response);
  });
  cleanups.push(async () => {
    try { await api.stop(); }
    finally { await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); }); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}/api/hosted`;
  const call = (path: string, payload?: unknown, header = operator) => fetch(`${base}${path}`, {
    redirect: "manual", headers: { "x-ms-client-principal": header, origin, "content-type": "application/json" },
    ...(payload === undefined ? {} : { method: "POST", body: JSON.stringify(payload) }),
  });
  return { call, base, port: address.port };
}

async function fixture(t: TestContext) {
  const directory = await mkdtemp(resolve(".hosted-api-test-"));
  const cleanups: (() => Promise<void>)[] = [];
  t.after(async () => {
    try { await Promise.all(cleanups.map(cleanup => cleanup())); }
    finally { await rm(directory, { force: true, recursive: true }); }
  });
  return { directory, open: (api: HostedApi, handle?: (request: IncomingMessage) => void) => listen(cleanups, api, handle) };
}

async function waitForMission(call: Awaited<ReturnType<typeof listen>>["call"], id: string, expected: Mission["status"]): Promise<Mission> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const response = await call(`/missions/${id}`);
    assert.equal(response.status, 200);
    const mission: Mission = await response.json();
    if (mission.status === expected || ["FAILED", "CANCELLED"].includes(mission.status) || Date.now() >= deadline) {
      assert.equal(mission.status, expected, JSON.stringify(mission.error ?? mission.plan?.exceptions));
      return mission;
    }
    await delay(30);
  }
}

test("hosted API requires an invitation and target role, denies cross-origin writes, and isolates missions", async () => {
  const directory = await mkdtemp(resolve(".hosted-api-invitation-"));
  const api = new HostedApi(config(directory), async () => { throw new Error("This test must not contact Dataverse."); });
  const server = createServer((req, res) => void api.listen(req, res));
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { port } = address;
  const alice = principal("alice", [inviteRole, target.role]);
  const bob = principal("bob", [inviteRole]);
  function call(path: string, header?: string, payload?: unknown, from = origin) {
    return fetch(`http://127.0.0.1:${port}/api/hosted${path}`, {
      headers: {
        ...(header ? { "x-ms-client-principal": header } : {}),
        ...(payload === undefined ? {} : { origin: from, "content-type": "application/json" }),
      },
      ...(payload === undefined ? {} : { method: "POST", body: JSON.stringify(payload) }),
    });
  }
  try {
    assert.equal((await call("/state")).status, 401);
    assert.equal((await call("/state", principal("charlie", ["authenticated"]))).status, 403);
    assert.equal((await call("/state", principal("charlie", [inviteRole], "github"))).status, 403);
    assert.equal((await call("/missions", alice, { mode: "synthetic" }, "https://other.example.test")).status, 403);
    const live = (path: string) => ({ mode: "live", targetId: target.id, files: [{ path, text: "test" }] });
    assert.equal((await call("/missions", bob, live("site.js"))).status, 404);
    for (const path of ["../site.js", "source\\site.js", "con.txt", "site/node_modules/a.js"]) {
      const rejected = await call("/missions", alice, live(path));
      assert.equal(rejected.status, 422, await rejected.text());
    }
    const created = await call("/missions", alice, { mode: "synthetic" });
    assert.equal(created.status, 202);
    const { id } = await created.json();
    assert.equal((await call(`/missions/${id}`, bob)).status, 404);
    assert.equal((await call(`/missions/${id}/evidence`, bob)).status, 404);
    assert.equal((await call(`/missions/${id}/report`, bob)).status, 404);
    let mission;
    for (let i = 0; i < 50; i++) {
      mission = await (await call(`/missions/${id}`, alice)).json();
      if (mission.status === "READY") break;
      await delay(30);
    }
    assert.equal(mission.status, "READY");
    assert.ok(mission.plan.changes.length > 0);
    const evidence = await call(`/missions/${id}/evidence`, alice);
    assert.equal(evidence.status, 200);
    assert.equal((await evidence.json()).mission.mode, "synthetic");
    assert.equal(evidence.headers.get("cache-control"), "no-store");
    const report = await call(`/missions/${id}/report`, alice);
    assert.equal(report.status, 200);
    assert.match(report.headers.get("content-disposition")!, /^attachment;/);
    assert.equal(report.headers.get("cache-control"), "no-store");
    assert.match(await report.text(), /SYNTHETIC SIMULATION/);
    await api.stop();
    await api.sweep(Date.now() + 11 * 86_400_000);
    assert.deepEqual(await readdir(directory), []);
  } finally {
    await api.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(directory, { force: true, recursive: true });
  }
});

test("delegated grants are target-, owner- and time-bound and do not redirect tokens", async () => {
  const settings = config(unusedDirectory, { PORTALSCOPE_AUTHORIZATION: "delegated" });
  const configured = settings.targets[0]!;
  let exchanges = 0;
  const authorization = new HostedAuthorization(settings, async (url, options) => {
    exchanges++;
    assert.equal(url, `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`);
    assert.equal(options?.redirect, "error");
    assert.ok(options?.body instanceof URLSearchParams);
    assert.ok(options.body.get("code_verifier"));
    return Response.json({ access_token: "test-token", expires_in: 600 });
  });
  const url = new URL(authorization.begin("alice", configured));
  const state = url.searchParams.get("state")!;
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  await assert.rejects(authorization.complete("bob", state, "code", [configured]), /different session/);
  await authorization.complete("alice", state, "code", [configured]);
  await assert.rejects(authorization.complete("alice", state, "code", [configured]), /expired/);
  const credential = authorization.credential("alice", configured);
  assert.deepEqual(await credential.getToken(`${configured.orgUrl}/.default`), { token: "test-token" });
  assert.equal(await credential.getToken("https://different.example.test/.default"), null);
  assert.equal(authorization.available("bob", configured), false);
  authorization.revoke("alice");
  assert.equal(await credential.getToken(`${configured.orgUrl}/.default`), null);
  const revokedState = new URL(authorization.begin("alice", configured)).searchParams.get("state")!;
  await assert.rejects(authorization.complete("alice", revokedState, "code", []), /Approved target not found/);
  assert.equal(exchanges, 1);
});

test("hosted browser mode requires approved egress and rejects foreign session state and non-read-only journeys", () => {
  assert.throws(() => config(unusedDirectory, { PORTALSCOPE_PROFILE: "browser-verification" }), /egress proxy/);
  const runtime = new HostedRuntime(new Store(unusedDirectory), "http://proxy.example:8080", target.siteUrl);
  assert.throws(() => runtime.attach(target.id, [], {
    cookies: [], origins: [{ origin: "https://different.example.test", localStorage: [{ name: "fixture", value: "not-a-token" }] }],
  }), /No host-scoped session/);
  for (const step of [{ action: "click", selector: "#apply" }, { action: "goto", path: "//different.example.test" }]) {
    const journey = journeySchema.parse({ name: "Pilot", profileId: target.id, steps: [step, { action: "visible", selector: "#result" }] });
    assert.throws(() => runtime.attach(target.id, [], undefined, journey), /same-site navigation and assertions/);
  }
});

test("hosted live collection scans uploaded source and verifies external declarations without writing to Dataverse", async t => {
  const { directory, open } = await fixture(t);
  const approved = { ...target, dataModel: "standard" };
  const settings = { PORTALSCOPE_AUTHORIZATION: "delegated", PORTALSCOPE_TARGETS: JSON.stringify([approved]) };
  let observedFields = "fixture_name";
  const dataverse: typeof fetch = async (input, request) => {
      const url = new URL(String(input));
      if (url.origin === "https://login.microsoftonline.com") {
        assert.equal(request?.method, "POST");
        return Response.json({ access_token: "delegated-test-token", expires_in: 600 });
      }
      assert.equal(url.origin, approved.orgUrl);
      assert.equal(request?.method, "GET");
      assert.equal(new Headers(request.headers).get("authorization"), "Bearer delegated-test-token");
      const path = decodeURIComponent(url.pathname);
      if (path.includes("ManyToManyRelationships")) return Response.json({ value: [{
        Entity1LogicalName: "adx_entitypermission", Entity2LogicalName: "adx_webrole",
        Entity1NavigationPropertyName: "roles", Entity2NavigationPropertyName: "permissions",
      }] });
      const logicalName = /EntityDefinitions\(LogicalName='(adx_(?:website|sitesetting|webrole|entitypermission))'\)/.exec(path)?.[1];
      if (logicalName) return Response.json({ LogicalName: logicalName, EntitySetName: `${logicalName}s`, PrimaryIdAttribute: `${logicalName}id` });
      if (path.includes("EntityDefinitions(LogicalName='fixture_order')")) {
        if (path.endsWith("/Attributes")) return Response.json({ value: ["fixture_orderid", "fixture_name"].map(LogicalName =>
          ({ LogicalName, AttributeType: "String" })) });
        if (path.endsWith("Relationships")) return Response.json({ value: [] });
        return Response.json({ LogicalName: "fixture_order", EntitySetName: "fixture_orders", PrimaryIdAttribute: "fixture_orderid",
          IsCustomEntity: true, IsActivity: false });
      }
      if (path.endsWith(`adx_websites(${approved.siteId})`)) return Response.json({ adx_websiteid: approved.siteId });
      if (path.endsWith("adx_sitesettings")) return Response.json({ value: [
        { adx_sitesettingid: "enabled", adx_name: "Webapi/fixture_order/enabled", adx_value: "true" },
        { adx_sitesettingid: "fields", adx_name: "Webapi/fixture_order/fields", adx_value: observedFields },
      ] });
      if (["adx_webroles", "adx_entitypermissions"].some(entity => path.endsWith(entity))) return Response.json({ value: [] });
      throw new Error("Unexpected Dataverse endpoint.");
  };
  const api = new HostedApi(config(directory, settings), dataverse);
  const { call } = await open(api);
  const connect = async (send: typeof call) => {
    const flow = await send("/authorization", { targetId: approved.id });
    assert.equal(flow.status, 200);
    const { url } = await flow.json();
    const state = new URL(url).searchParams.get("state");
    const callback = await send(`/authorization/callback?state=${state}&code=test-code`);
    assert.equal(callback.status, 303);
    assert.equal(callback.headers.get("location"), "/");
  };
  const request = { mode: "live", targetId: approved.id, files: [{ path: "site/contoso.js",
    text: 'webapi.safeAjax({ type: "GET", url: "/_api/fixture_orders?$select=fixture_name" });' }] };
  assert.equal((await call("/missions", request)).status, 403);
  assert.equal((await (await call("/state")).json()).targets[0].connected, false);
  assert.equal((await call("/authorization/callback")).status, 403);
  await connect(call);
  const created = await call("/missions", request);
  assert.equal(created.status, 202, await created.clone().text());
  const { id } = await created.json();
  const mission = await waitForMission(call, id, "CONFIG_VERIFIED");
  assert.equal(mission.scan?.files[0]?.path.replaceAll("\\", "/"), "site/contoso.js");
  assert.equal(mission.scan?.sourceRoot, "UPLOADED");
  assert.equal(mission.sourceDirectory, undefined);
  assert.equal(mission.target.sourcePath, undefined);
  assert.equal(mission.verification?.complete, false);
  assert.ok(mission.verification?.runtime.some(row =>
    row.name === "Hosted browser verification" && row.status === "UNVERIFIED"));
  const report = await call(`/missions/${id}/report`);
  assert.equal(report.status, 200);
  const reportText = await report.text();
  assert.match(reportText, /RECORDED LIVE ANALYSIS/);
  assert.match(reportText, /Hosted browser verification/);
  assert.doesNotMatch(reportText, /delegated-test-token/);
  const invitedOnly = principal("operator", [inviteRole]);
  assert.equal((await call(`/missions/${id}/report`, undefined, invitedOnly)).status, 404);
  assert.deepEqual((await (await call("/state", undefined, invitedOnly)).json()).missions, []);
  assert.equal((await call(`/missions/${id}`, { action: "simulate", planHash: mission.plan!.hash })).status, 422);
  assert.equal((await call(`/missions/${id}`, { action: "verify", storageState: {} })).status, 422);

  observedFields = "*";
  const queued = await call("/missions", request);
  assert.equal(queued.status, 202);
  const { id: reviewedId } = await queued.json();
  const reviewed = await waitForMission(call, reviewedId, "READY");
  const note = "Fixture administrator narrowed the field list.";
  assert.ok(reviewed.plan?.changes.length);
  observedFields = "fixture_name";
  const verification = await call(`/missions/${reviewedId}`, {
    action: "verify", declaration: { planHash: reviewed.plan.hash, note, confirmed: true },
  });
  assert.equal(verification.status, 202, await verification.clone().text());
  const external = await waitForMission(call, reviewedId, "CONFIG_VERIFIED");
  assert.equal(external.external?.note, note);
  assert.equal(external.external?.outcome?.state, "CORROBORATED");
  assert.deepEqual(await (await call("/logout", {})).json(), { signedOut: true });
  assert.equal((await (await call("/state")).json()).targets[0].connected, false);

  const browser = new HostedApi(config(directory, { ...settings, PORTALSCOPE_PROFILE: "browser-verification",
    PORTALSCOPE_BROWSER_PROXY: "http://proxy.example.test:8080" }), dataverse);
  const { call: browserCall } = await open(browser);
  await connect(browserCall);
  const verify = t.mock.method(Runtime.prototype, "verify", async (
    ...[_site, _inventory, _source, profiles, journeys, readOnly]: Parameters<Runtime["verify"]>
  ) => {
    assert.equal(readOnly, true);
    assert.equal(profiles[0]?.name, "Imported session");
    if (journeys.length) {
      assert.equal(journeys[0]?.profileId, profiles[0]?.id);
      assert.equal(journeys[0]?.name, "Read orders");
    }
    return [];
  });
  const storageState = { cookies: [], origins: [{ origin: approved.siteUrl, localStorage: [{ name: "fixture", value: "non-secret" }] }] };
  const verifyPath = `/missions/${id}`;
  for (const browserInput of [{ storageState }, { storageState, journey: {
    name: "Read orders", steps: [{ action: "visible", selector: "#orders" }],
  } }]) {
    assert.equal((await browserCall(verifyPath, { action: "verify", ...browserInput })).status, 202);
    await waitForMission(browserCall, id, "CONFIG_VERIFIED");
  }
  assert.deepEqual(verify.mock.calls.map(call => call.arguments[4].length), [0, 1]);
});

test("hosted requests validate media type, JSON and upload budgets before starting a mission", async t => {
  const { directory, open } = await fixture(t);
  const api = new HostedApi(config(directory), noNetwork);
  const { base, call, port } = await open(api, req => {
    if (req.headers["x-fixture-encoding"]) req.setEncoding("utf8");
  });
  const headers = { origin, "x-ms-client-principal": operator };
  const post = (body: string, type?: string) => fetch(`${base}/missions`, {
    method: "POST", body, headers: { ...headers, ...(type ? { "content-type": type } : {}) },
  });
  for (const [response, status, message] of [
    [await post("fixture"), 415, /Send application\/json/],
    [await post("{", "application/json"), 400, /Invalid JSON/],
    [await post("{}", "application/json; charset=utf-8"), 422, /mode/],
    [await call("/logout"), 404, /operation not found/],
    [await call("/state", {}), 404, /operation not found/],
    [await call("/missions/new"), 404, /operation not found/],
    [await call("/missions/000"), 422, /input/],
    [await call("/authorization", { targetId: target.id }), 409, /application identity/],
  ] as const) {
    assert.equal(response.status, status);
    assert.match((await response.json()).error, message);
  }
  const send = (body: string, length?: number) => new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
    const stream = request({ host: "127.0.0.1", port, path: "/api/hosted/missions", method: "POST",
      headers: { ...headers, "content-type": "application/json", "x-fixture-encoding": "utf8",
        ...(length !== undefined ? { "content-length": length } : { "transfer-encoding": "chunked" }) },
    }, response => {
      response.setEncoding("utf8");
      let text = "";
      response.on("data", chunk => { text += chunk; });
      response.once("end", () => resolve({ status: response.statusCode, text }));
      response.once("error", reject);
    });
    stream.once("error", reject);
    stream.setTimeout(5000, () => stream.destroy(new Error("Local upload timed out")));
    stream.end(body);
  });
  const oversized = 4 * 1024 * 1024 + 1;
  for (const response of [await send("x".repeat(oversized), oversized), await send("x".repeat(oversized))]) {
    assert.equal(response.status, 413, response.text);
    assert.match(JSON.parse(response.text).error, /Request exceeds 4 MiB/);
  }
  const live = (files: { path: string; text: string }[]) => call("/missions", { mode: "live", targetId: target.id, files });
  const file = (path: string) => ({ path, text: "" });
  for (const [files, message] of [
    [[file("source.js"), file("Source.js")], /duplicate file paths/],
    [[file("source.js"), file("source.js/nested.js")], /file and directory/],
    [[file("nested/path/file/with/more/than/twelve/directory/levels/a/b/c/d.js")], /prohibited path/],
    [[file("site.js ")], /prohibited path/],
  ] as const) {
    const response = await live([...files]);
    assert.equal(response.status, 422);
    assert.match((await response.json()).error, message);
  }
  const source = await live(Array.from({ length: 5 }, (_, i) => ({ path: `source${i}.js`, text: "é".repeat(250_000) })));
  assert.equal(source.status, 413);
  assert.match((await source.json()).error, /source must not exceed 2 MiB/);
  assert.deepEqual(await readdir(join(workspace(directory), "sources")), []);
});

test("hosted upload is removed and the workspace is released if mission startup fails", async t => {
  const { directory, open } = await fixture(t);
  const api = new HostedApi(config(directory), noNetwork);
  const { call } = await open(api);
  const error = t.mock.method(console, "error", () => {});
  const save = t.mock.method(Store.prototype, "saveTarget", async () => { throw new Error("sensitive fixture failure"); });
  const response = await call("/missions", {
    mode: "live", targetId: target.id, files: [{ path: "scripts/site.js", text: "fixture" }],
  });
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: "The hosted operation failed. Check the service logs." });
  assert.deepEqual(await readdir(join(workspace(directory), "sources")), []);
  assert.ok(error.mock.calls.some(call => String(call.arguments[0]).includes("hosted-request")));
  assert.ok(error.mock.calls.every(call => !String(call.arguments[0]).includes("sensitive fixture failure")));
  save.mock.restore();
  const next = await call("/missions", { mode: "synthetic" });
  assert.equal(next.status, 202);
  const { id } = await next.json();
  await waitForMission(call, id, "READY");
});

test("hosted timeout reports cancellation, browser and mission cleanup failures without retaining capacity", async t => {
  const { directory, open } = await fixture(t);
  const api = new HostedApi(config(directory), noNetwork);
  const { call } = await open(api);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const originalWait = Engine.prototype.wait;
  const wait = t.mock.method(Engine.prototype, "wait", async function (this: Engine, id: string) {
    await originalWait.call(this, id);
    await gate;
    throw new Error("sensitive persistence failure");
  });
  const cancel = t.mock.method(Engine.prototype, "cancel", () => { throw new Error("sensitive cancellation failure"); });
  const close = t.mock.method(HostedRuntime.prototype, "close", async () => { throw new Error("sensitive browser failure"); });
  const shutdown = t.mock.method(Engine.prototype, "shutdown", async () => { throw new Error("sensitive cleanup failure"); });
  const errors = t.mock.method(console, "error", () => {});
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const response = await call("/missions", { mode: "synthetic" });
    assert.equal(response.status, 202);
    const { id } = await response.json();
    t.mock.timers.tick(20 * 60_000);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(cancel.mock.calls[0]?.arguments, [id]);
    assert.equal(close.mock.callCount(), 1);
    release();
    await assert.rejects(wait.mock.calls[0]!.result!, /sensitive persistence failure/);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(shutdown.mock.callCount(), 1);
    const messages = errors.mock.calls.map(call => String(call.arguments[0]));
    for (const message of ["Hosted mission cancellation failed.", "Hosted browser shutdown failed.",
      "Hosted mission persistence failed. The next request will attempt recovery.", "Hosted mission cleanup failed."]) {
      assert.ok(messages.includes(message), message);
    }
    assert.ok(messages.every(message => !message.includes("sensitive")));
  } finally {
    release();
    t.mock.timers.reset();
  }
  wait.mock.restore();
  cancel.mock.restore();
  close.mock.restore();
  shutdown.mock.restore();
  const next = await call("/missions", { mode: "synthetic" });
  assert.equal(next.status, 202);
  const { id } = await next.json();
  await waitForMission(call, id, "READY");
});

test("hosted missions support source-bound review, dry-run simulation and read-only re-verification", async t => {
  const { directory, open } = await fixture(t);
  const api = new HostedApi(config(directory), noNetwork);
  const { call, base } = await open(api);
  const queued = await call("/missions", { mode: "synthetic" });
  assert.equal(queued.status, 202);
  const { id } = await queued.json();
  const path = `/missions/${id}`;
  const ready = await waitForMission(call, id, "READY");
  const source = ready.scan!.calls.find(call => call.status === "RESOLVED")!;
  const review = { kind: "resolve", callId: source.id, sourceHash: source.sourceHash, note: "Reviewed the fixture order read.",
    confirmed: true, method: source.method, url: source.url, entitySet: source.entitySet, columns: source.columns };
  const accepted = await call(path, { action: "resolve", resolution: review });
  assert.equal(accepted.status, 202, await accepted.clone().text());
  const reviewed: Mission = await accepted.json();
  assert.equal(reviewed.scan?.sourceRoot, "SYNTHETIC");
  assert.equal(reviewed.resolutions[0]?.callId, source.id);
  assert.equal((await call(`${path}/evidence`, {})).status, 404);
  assert.equal((await fetch(`${base}${path}`, { method: "PUT", headers: { "x-ms-client-principal": operator } })).status, 404);
  const simulation = await call(path, { action: "simulate", planHash: reviewed.plan?.hash });
  assert.equal(simulation.status, 202);
  const applied = await waitForMission(call, id, "VERIFIED");
  assert.ok(applied.applied.length > 0);
  const verification = await call(path, { action: "verify" });
  assert.equal(verification.status, 202);
  assert.equal((await waitForMission(call, id, "VERIFIED")).verification?.complete, true);

  const state = await (await call("/state")).json();
  assert.equal(state.missions[0].id, id);
  assert.equal(state.targets[0].connected, true);
  assert.equal(state.targets[0].role, undefined);
  assert.equal(state.targets[0].tenantId, undefined);
  assert.equal(state.incompleteHistory, false);
  const records = join(workspace(directory), "missions");
  await writeFile(join(records, `${randomUUID()}.json`), "damaged historical record");
  assert.equal((await (await call("/state")).json()).incompleteHistory, true);
  for (let i = 0; i < 28; i++) await writeFile(join(records, `${randomUUID()}.json`), "{}");
  const cap = await call("/missions", { mode: "synthetic" });
  assert.equal(cap.status, 429);
  assert.match((await cap.json()).error, /30-mission cap/);
});

test("hosted retention ignores unrelated entries, preserves fresh workspaces and falls back to directory age", async t => {
  const { directory, open } = await fixture(t);
  const now = Date.now();
  const fresh = workspace(directory, "fresh");
  const legacy = workspace(directory, "legacy");
  const corrupt = workspace(directory, "corrupt");
  const shared = join(directory, "shared");
  const nonDirectory = join(directory, "a".repeat(64));
  for (const path of [fresh, legacy, corrupt, shared]) await mkdir(path);
  await writeFile(nonDirectory, "");
  await writeFile(join(fresh, "created"), String(now));
  await writeFile(join(corrupt, "created"), String(now + 60_000));
  const old = new Date(now - 11 * 86_400_000);
  await utimes(legacy, old, old);

  const api = new HostedApi(config(directory), noNetwork);
  await assert.rejects(api.sweep(now), /retention metadata is invalid/);
  await writeFile(join(corrupt, "created"), String(+old));
  await api.sweep(now);
  assert.deepEqual((await readdir(directory)).sort(), [fresh, nonDirectory, shared].map(path => basename(path)).sort());

  const { call } = await open(api);
  const operatorWorkspace = workspace(directory);
  await mkdir(operatorWorkspace);
  await writeFile(join(operatorWorkspace, "created"), String(+old));
  await writeFile(join(operatorWorkspace, "outdated-data"), "");
  assert.equal((await call("/state")).status, 200);
  assert.ok(!(await readdir(operatorWorkspace)).includes("outdated-data"));
  const err = t.mock.method(console, "error", () => {});
  await writeFile(join(operatorWorkspace, "created"), "not a timestamp");
  const failure = await call("/state");
  assert.equal(failure.status, 500);
  assert.deepEqual(await failure.json(), { error: "The hosted operation failed. Check the service logs." });
  assert.deepEqual(JSON.parse(String(err.mock.calls[0]?.arguments[0])), { operation: "hosted-request", kind: "Error" });
  await api.stop();
  assert.equal((await call("/state")).status, 503);
});
