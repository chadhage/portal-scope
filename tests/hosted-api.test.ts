import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { HostedApi } from "../cockpit/hosted-api.ts";
import { HostedAuthorization } from "../cockpit/hosted-auth.ts";
import { inviteRole, loadHostedConfig } from "../cockpit/hosted-config.ts";
import { HostedRuntime } from "../cockpit/hosted-runtime.ts";
import { Store } from "../cockpit/store.ts";
import { journeySchema } from "../cockpit/types.ts";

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

test("hosted API requires an invitation and target role, denies cross-origin writes, and isolates missions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-hosted-test-"));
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
  const settings = config(tmpdir(), { PORTALSCOPE_AUTHORIZATION: "delegated" });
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
  assert.throws(() => config(join(tmpdir(), "test-hosted-workspace"), { PORTALSCOPE_PROFILE: "browser-verification" }), /egress proxy/);
  const runtime = new HostedRuntime(new Store(join(tmpdir(), "test-hosted-workspace")), "http://proxy.example:8080", target.siteUrl);
  assert.throws(() => runtime.attach(target.id, [], {
    cookies: [], origins: [{ origin: "https://different.example.test", localStorage: [{ name: "fixture", value: "not-a-token" }] }],
  }), /No host-scoped session/);
  for (const step of [{ action: "click", selector: "#apply" }, { action: "goto", path: "//different.example.test" }]) {
    const journey = journeySchema.parse({ name: "Pilot", profileId: target.id, steps: [step, { action: "visible", selector: "#result" }] });
    assert.throws(() => runtime.attach(target.id, [], undefined, journey), /same-site navigation and assertions/);
  }
});

test("hosted live collection reads the configured Dataverse site and scans the uploaded source without writing to Dataverse", async t => {
  const directory = await mkdtemp(join(tmpdir(), "portalscope-hosted-live-test-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const approved = { ...target, dataModel: "standard" };
  const api = new HostedApi(config(directory, { PORTALSCOPE_AUTHORIZATION: "delegated", PORTALSCOPE_TARGETS: JSON.stringify([approved]) }),
    async (input, request) => {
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
        { adx_sitesettingid: "fields", adx_name: "Webapi/fixture_order/fields", adx_value: "fixture_name" },
      ] });
      if (["adx_webroles", "adx_entitypermissions"].some(entity => path.endsWith(entity))) return Response.json({ value: [] });
      throw new Error("Unexpected Dataverse endpoint.");
    });
  const server = createServer((req, res) => void api.listen(req, res));
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(async () => {
    await api.stop();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const { port } = address;
  const call = (path: string, payload?: unknown) => fetch(`http://127.0.0.1:${port}/api/hosted${path}`, {
    redirect: "manual",
    headers: { "x-ms-client-principal": principal("operator", [inviteRole, approved.role]), origin, "content-type": "application/json" },
    ...(payload === undefined ? {} : { method: "POST", body: JSON.stringify(payload) }),
  });
  const request = { mode: "live", targetId: approved.id, files: [{ path: "site/contoso.js",
    text: 'webapi.safeAjax({ type: "GET", url: "/_api/fixture_orders?$select=fixture_name" });' }] };
  assert.equal((await call("/missions", request)).status, 403);
  const flow = await call("/authorization", { targetId: approved.id });
  assert.equal(flow.status, 200);
  const { url } = await flow.json();
  const state = new URL(url).searchParams.get("state");
  assert.equal((await call(`/authorization/callback?state=${state}&code=test-code`)).status, 303);
  const created = await call("/missions", request);
  assert.equal(created.status, 202, await created.clone().text());
  const { id } = await created.json();
  let mission;
  for (let i = 0; i < 100; i++) {
    mission = await (await call(`/missions/${id}`)).json();
    if (["CONFIG_VERIFIED", "BLOCKED", "FAILED"].includes(mission.status)) break;
    await delay(30);
  }
  assert.equal(mission.status, "CONFIG_VERIFIED", JSON.stringify(mission.error ?? mission.plan?.exceptions));
  assert.equal(mission.scan.files[0].path.replaceAll("\\", "/"), "site/contoso.js");
  assert.equal(mission.scan.sourceRoot, "UPLOADED");
  assert.equal(mission.sourceDirectory, undefined);
  assert.equal(mission.target.sourcePath, undefined);
  assert.equal(mission.verification.complete, false);
  assert.ok(mission.verification.runtime.some((row: { name: string; status: string }) =>
    row.name === "Hosted browser verification" && row.status === "UNVERIFIED"));
  const report = await call(`/missions/${id}/report`);
  assert.equal(report.status, 200);
  const reportText = await report.text();
  assert.match(reportText, /RECORDED LIVE ANALYSIS/);
  assert.match(reportText, /Hosted browser verification/);
  assert.doesNotMatch(reportText, /delegated-test-token/);
  const revoked = await fetch(`http://127.0.0.1:${port}/api/hosted/missions/${id}/report`, {
    headers: { "x-ms-client-principal": principal("operator", [inviteRole]) },
  });
  assert.equal(revoked.status, 404);
  assert.equal((await call(`/missions/${id}`, { action: "simulate", planHash: mission.plan.hash })).status, 422);
});
