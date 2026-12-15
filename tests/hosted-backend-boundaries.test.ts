import assert from "node:assert/strict";
import { ClientSecretCredential } from "@azure/identity";
import { chromium } from "@playwright/test";
import type { Browser, BrowserContext, BrowserContextOptions, Route, WebSocketRoute } from "@playwright/test";
import { resolve } from "node:path";
import { test } from "node:test";
import { HostedAuthorization, invitedPrincipal } from "../cockpit/hosted-auth.ts";
import { inviteRole, loadHostedConfig } from "../cockpit/hosted-config.ts";
import { HostedRuntime } from "../cockpit/hosted-runtime.ts";
import { Runtime } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { journeySchema } from "../cockpit/types.ts";
import type { RoleProfile, RuntimeCheck, Target } from "../cockpit/types.ts";
import { inventory } from "../fixtures/factory.ts";

const origin = "https://pilot.example.test";
const target = {
  id: "ea51f40a-adfd-4f4b-866d-aa88be962c30", tenantId: "c0f56810-af92-4cb7-9af9-bc70e08979a1",
  name: "Fixture", environment: "uat", orgUrl: "https://fixture.crm.dynamics.com",
  siteUrl: "https://fixture.powerappsportals.com", siteId: "e7438d5a-8d14-41c4-ab41-35c651a32e20",
  dataModel: "standard", role: "portalscope_target_fixture",
} as const;
const otherTarget = { ...target, id: "eceea762-aa7a-4a56-b8f7-435f824ecbcd", role: "portalscope_target_second" };
const proxy = "http://proxy.example.test:8080";
const directory = resolve(".hosted-boundaries-unused");
const settings = {
  PORTALSCOPE_ORIGIN: origin, PORTALSCOPE_DATA_DIR: directory, PORTALSCOPE_PROFILE: "analysis",
  PORTALSCOPE_AUTHORIZATION: "delegated", PORTALSCOPE_DATAVERSE_CLIENT_ID: "064b27ea-b486-4551-943d-07bab4432bd1",
  PORTALSCOPE_DATAVERSE_CLIENT_SECRET: "synthetic-only", PORTALSCOPE_TARGETS: JSON.stringify([target]),
};

test("hosted configuration requires exact origins, provisioned settings and unambiguous target bindings", () => {
  assert.equal(loadHostedConfig(settings).retentionMs, 10 * 86_400_000);
  for (const [overrides, message] of [
    [{ PORTALSCOPE_ORIGIN: "http://pilot.example.test" }, /exact HTTPS origin/],
    [{ PORTALSCOPE_ORIGIN: `${origin}/` }, /exact HTTPS origin/],
    [{ PORTALSCOPE_DATA_DIR: "relative" }, /absolute path/],
    [{ PORTALSCOPE_DATAVERSE_CLIENT_SECRET: "@Microsoft.KeyVault(example)" }, /resolved by the host/],
    [{ PORTALSCOPE_TARGETS: undefined }, /expected array to have >=1 items/],
    [{ PORTALSCOPE_TARGETS: JSON.stringify([target, { ...otherTarget, id: target.id }]) }, /IDs must be unique/],
    [{ PORTALSCOPE_TARGETS: JSON.stringify([target, { ...otherTarget, role: target.role }]) }, /roles must be unique/],
  ] as const) {
    assert.throws(() => loadHostedConfig({ ...settings, ...overrides }), message);
  }
  const browser = { ...settings, PORTALSCOPE_PROFILE: "browser-verification", PORTALSCOPE_BROWSER_PROXY: proxy };
  for (const invalid of ["proxy.example.test:8080", "http://proxy.example.test:65536"]) {
    assert.throws(() => loadHostedConfig({ ...browser, PORTALSCOPE_BROWSER_PROXY: invalid }), /egress proxy/);
  }
  assert.throws(() => loadHostedConfig({ ...browser, PORTALSCOPE_TARGETS:
    JSON.stringify([target, { ...otherTarget, siteUrl: "https://second.powerappsportals.com" }]) }), /separate browser-verification instance/);
  assert.deepEqual(loadHostedConfig({ ...browser, PORTALSCOPE_RETENTION_DAYS: "3",
    PORTALSCOPE_TARGETS: JSON.stringify([target, otherTarget]) }), {
    origin, directory, targets: [target, otherTarget], profile: "browser-verification", authorization: "delegated",
    clientId: settings.PORTALSCOPE_DATAVERSE_CLIENT_ID, secret: settings.PORTALSCOPE_DATAVERSE_CLIENT_SECRET,
    retentionMs: 3 * 86_400_000, proxy,
  });
});

test("linked ingress principals require a valid identity and use the stable user ID for workspace ownership", () => {
  const encode = (value: string) => Buffer.from(value).toString("base64");
  const identity = { identityProvider: "aad", userId: "fixture-user", userRoles: [inviteRole, target.role] };
  assert.throws(() => invitedPrincipal("not base64"), { status: 401 });
  assert.throws(() => invitedPrincipal("A".repeat(8193)), { status: 401 });
  assert.throws(() => invitedPrincipal(encode("{")), { status: 401, message: /Invalid sign-in principal/ });
  assert.throws(() => invitedPrincipal(encode(JSON.stringify({ ...identity, userId: "" }))), { status: 403 });
  const first = invitedPrincipal(encode(JSON.stringify({ ...identity, userDetails: "before@example.test" })));
  const renamed = invitedPrincipal(encode(JSON.stringify({ ...identity, userDetails: "after@example.test" })));
  assert.match(first.owner, /^[0-9a-f]{64}$/);
  assert.equal(first.owner, renamed.owner);
  assert.deepEqual(first.roles, new Set(identity.userRoles));
});

test("delegated authorization bounds pending sign-ins and applies the expiry and renewal windows", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const fetcher = t.mock.fn<typeof fetch>(async () => Response.json({ access_token: "mock-token", expires_in: 7200 }));
  const auth = new HostedAuthorization(loadHostedConfig(settings), fetcher);
  const stateFor = (owner: string) => new URL(auth.begin(owner, target)).searchParams.get("state")!;
  const superseded = stateFor("initial");
  const current = stateFor("initial");
  await assert.rejects(auth.complete("initial", superseded, "code", [target]), { status: 403 });
  for (let i = 0; i < 63; i++) stateFor(`fixture-${i}`);
  assert.throws(() => stateFor("over-capacity"), { status: 429 });
  await assert.rejects(auth.complete("initial", current, null, [target]), { status: 422 });
  await assert.rejects(auth.complete("oversize", stateFor("oversize"), "a".repeat(8193), [target]), { status: 422 });
  const expired = stateFor("expires");
  now += 5 * 60_000;
  await assert.rejects(auth.complete("expires", expired, "code", [target]), { status: 403 });
  const revoked = stateFor("revoked");
  const valid = stateFor("valid");
  auth.revoke("revoked");
  await assert.rejects(auth.complete("revoked", revoked, "code", [target]), { status: 403 });
  assert.equal(fetcher.mock.callCount(), 0);

  fetcher.mock.mockImplementationOnce(async () => new Response(null, { status: 403 }));
  await assert.rejects(auth.complete("consent", stateFor("consent"), "code", [target]), { status: 403, message: /tenant consent/ });
  fetcher.mock.mockImplementationOnce(async () => Response.json({ access_token: "mock-token", expires_in: 0 }));
  await assert.rejects(auth.complete("invalid", stateFor("invalid"), "code", [target]), /positive|>0/);
  assert.equal(auth.available("invalid", target), false);
  await auth.complete("valid", valid, "code", [target]);
  assert.throws(() => auth.credential("valid", otherTarget), { status: 403 });
  const credential = auth.credential("valid", target);
  now += 59 * 60_000 - 1;
  assert.equal(auth.available("valid", target), true);
  now += 1;
  assert.equal(auth.available("valid", target), false);
  auth.revoke("another");
  const scope = `${target.orgUrl}/.default`;
  assert.deepEqual(await credential.getToken(scope), { token: "mock-token" });
  now += 60_000;
  assert.equal(await credential.getToken(scope), null);
  auth.sweep();
  assert.equal(await credential.getToken(scope), null);
});

test("application credentials reuse the tenant client but request only their target scope", async t => {
  const getToken = t.mock.method(ClientSecretCredential.prototype, "getToken", async () =>
    ({ token: "fake-app-token", expiresOnTimestamp: 123 }));
  const auth = new HostedAuthorization(loadHostedConfig({ ...settings, PORTALSCOPE_AUTHORIZATION: "application" }));
  assert.throws(() => auth.begin("owner", target), { status: 409 });
  assert.equal(auth.available("owner", target), true);
  const anotherOrg = { ...otherTarget, orgUrl: "https://second.crm.dynamics.com" };
  const first = auth.credential("owner", target);
  const second = auth.credential("owner", anotherOrg);
  assert.equal(await first.getToken(`${anotherOrg.orgUrl}/.default`), null);
  assert.equal(getToken.mock.callCount(), 0);
  assert.equal((await first.getToken(`${target.orgUrl}/.default`))?.token, "fake-app-token");
  assert.equal((await second.getToken(`${anotherOrg.orgUrl}/.default`))?.token, "fake-app-token");
  assert.deepEqual(getToken.mock.calls.map(call => call.arguments[0]), [
    `${target.orgUrl}/.default`, `${anotherOrg.orgUrl}/.default`,
  ]);
  assert.equal(getToken.mock.calls[0]?.this, getToken.mock.calls[1]?.this);
});

class ObservableHostedRuntime extends HostedRuntime {
  override sessionState(profile: RoleProfile) { return super.sessionState(profile); }
  override launch(headless: boolean) { return super.launch(headless); }
  override context(browser: Browser, options: BrowserContextOptions) { return super.context(browser, options); }
}

test("hosted runtime hands only site-scoped sessions and read-only journeys to browser verification", async t => {
  const runtime = new ObservableHostedRuntime(new Store(directory), proxy, target.siteUrl);
  const analysis = new ObservableHostedRuntime(new Store(directory), undefined, target.siteUrl);
  const { role: _role, ...bound } = target;
  const site: Target = { ...bound, sourceMode: "download", credential: "default", monitorMinutes: 0, createdAt: new Date().toISOString() };
  const inv = inventory();
  const scan = { sourceRoot: "SYNTHETIC", sourceHash: "", files: [], errors: [], calls: [] };
  const checkStop = () => {};
  const roleIds = [target.id];
  const cookie = { name: "fixture", value: "non-secret", domain: new URL(target.siteUrl).hostname, path: "/",
    expires: -1, httpOnly: true, secure: true, sameSite: "Lax" as const };
  const storage = { cookies: [cookie, { ...cookie, name: "insecure", secure: false }, { ...cookie, domain: "other.example.test" }],
    origins: [{ origin: target.siteUrl, localStorage: [{ name: "fixture", value: "non-secret" }] },
      { origin, localStorage: [] }] };
  const journey = journeySchema.parse({ name: "Read order", profileId: target.id,
    steps: [{ action: "goto", path: "/orders" }, { action: "text", selector: "#title", text: "Orders" }] });

  assert.equal((await analysis.capability()).available, false);
  assert.equal((await analysis.verify(site, inv, scan, [], [], false, checkStop))[0]?.status, "UNVERIFIED");
  assert.throws(() => runtime.attach(target.id, roleIds, undefined), /role session/);
  assert.throws(() => runtime.attach(target.id, [], undefined, { ...journey,
    steps: [{ action: "fill", selector: "input", value: "fixture" }] }), /navigation and assertions/);
  await assert.rejects(runtime.sessionState({ id: target.id, targetId: target.id, roleIds, name: "Expired", status: "READY",
    anonymous: false }), /session expired/);

  const verified: RuntimeCheck[] = [{ name: "Read order", profile: "Imported session", status: "PASS", message: "mocked browser check" }];
  const verify = t.mock.method(Runtime.prototype, "verify", async (..._args: Parameters<Runtime["verify"]>) => verified);
  runtime.attach(target.id, roleIds, storage, journey);
  assert.equal(await runtime.verify(site, inv, scan, [], [], false, checkStop), verified);
  const args = verify.mock.calls[0]!.arguments;
  const profile = args[3][0]!;
  assert.deepEqual({ ...profile, id: undefined }, { id: undefined, targetId: target.id, roleIds, name: "Imported session",
    anonymous: false, status: "READY" });
  assert.deepEqual(args[4], [{ ...journey, id: args[4][0]!.id, targetId: target.id, profileId: profile.id }]);
  assert.deepEqual(args.slice(5), [true, checkStop]);
  assert.deepEqual(await runtime.sessionState(profile), { cookies: [cookie], origins: [storage.origins[0]] });

  runtime.attach(target.id, [], undefined);
  await runtime.verify(site, inv, scan, [], [], false, checkStop);
  const [anonymous] = verify.mock.calls[1]!.arguments[3];
  assert.equal(anonymous?.status, "ANONYMOUS");
  assert.equal(await runtime.sessionState(anonymous!), undefined);
  assert.deepEqual(verify.mock.calls[1]!.arguments[4], []);
});

test("hosted Chromium disables desktop capture, routes only approved reads and closes WebSockets", async t => {
  const runtime = new ObservableHostedRuntime(new Store(directory), proxy, target.siteUrl);
  const disabled = new ObservableHostedRuntime(new Store(directory), undefined, target.siteUrl);
  const context = {
    route: t.mock.fn<(pattern: string, handler: (route: Route) => Promise<void>) => Promise<void>>(async () => {}),
    routeWebSocket: t.mock.fn<(pattern: string, handler: (route: WebSocketRoute) => Promise<void>) => Promise<void>>(async () => {}),
  };
  const newContext = t.mock.fn(async (_options: BrowserContextOptions) => context as unknown as BrowserContext);
  const browser = { newContext } as unknown as Browser;
  const launch = t.mock.method(chromium, "launch", async () => browser);
  assert.equal((await runtime.capability()).name, "Browser verification");
  await assert.rejects(runtime.launch(false), /Interactive desktop/);
  await assert.rejects(disabled.launch(true), /Interactive desktop/);
  assert.equal(launch.mock.callCount(), 0);
  assert.equal(await runtime.launch(true), browser);
  assert.deepEqual(launch.mock.calls[0]?.arguments, [{ headless: true, chromiumSandbox: true, proxy: { server: proxy, bypass: "<-loopback>" } }]);
  assert.equal(await runtime.context(browser, { acceptDownloads: true, serviceWorkers: "allow", locale: "en-US" }), context);
  assert.deepEqual(newContext.mock.calls[0]?.arguments, [{ acceptDownloads: false, serviceWorkers: "block", locale: "en-US" }]);
  const [pattern, route] = context.route.mock.calls[0]!.arguments;
  assert.equal(pattern, "**/*");
  for (const [url, method, allowed] of [
    [`${target.siteUrl}/orders`, "GET", true], [`${target.siteUrl}/orders`, "OPTIONS", true],
    [`${target.siteUrl}/orders`, "POST", false], [`${origin}/orders`, "GET", false],
  ] as const) {
    const abort = t.mock.fn(async (_reason: string) => {});
    const proceed = t.mock.fn(async () => {});
    await route({ request: () => ({ url: () => url, method: () => method }), abort, continue: proceed } as unknown as Route);
    assert.deepEqual(abort.mock.calls.map(call => call.arguments), allowed ? [] : [["blockedbyclient"]]);
    assert.equal(proceed.mock.callCount(), allowed ? 1 : 0);
  }
  const [webSockets, socket] = context.routeWebSocket.mock.calls[0]!.arguments;
  assert.equal(webSockets, "**/*");
  const close = t.mock.fn(async () => {});
  await socket({ close } as unknown as WebSocketRoute);
  assert.equal(close.mock.callCount(), 1);
});
