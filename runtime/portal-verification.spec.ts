import { test as base } from "@playwright/test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Browser, BrowserContextOptions } from "@playwright/test";
import { Runtime } from "../cockpit/runtime.ts";
import { Store } from "../cockpit/store.ts";
import { inventory, scan } from "../fixtures/factory.ts";
import type { Journey, RoleProfile, Target } from "../cockpit/types.ts";
import { targetInputSchema } from "../cockpit/types.ts";

class FixtureRuntime extends Runtime {
  requests: { method: string; path: string }[] = [];
  empty = false;
  drift = false;
  denialStatus = 400;
  denialMessage = "Attribute is not enabled for Web API.";
  protected override async checkSite(siteUrl: string) {
    assert.equal(siteUrl, "https://portal.example.invalid");
  }
  protected override async context(browser: Browser, options: BrowserContextOptions) {
    const context = await super.context(browser, options);
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      assert.equal(url.origin, "https://portal.example.invalid", "All browser requests must use the in-memory fixture origin.");
      this.requests.push({ method: request.method(), path: url.pathname });
      if (url.pathname === "/") {
        await route.fulfill({ contentType: "text/html", body: `<!doctype html><html><body>
          <h1>Fixture dashboard</h1><p id="result">Not submitted</p>
          <button onclick="fetch('/_api/fixture_orders',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'}).then(()=>document.querySelector('#result').textContent='Submitted')">Submit fixture</button>
          <script>
            window.shell={getTokenDeferred(){return {done(callback){callback("synthetic-token");return this},fail(){return this}}}};
            fetch("/workflow",{method:"POST"}).catch(()=>{});
          </script></body></html>` });
        return;
      }
      if (request.method() === "POST") { await route.fulfill({ status: 201, json: {} }); return; }
      if (url.searchParams.get("$select") === "fixture_private") {
        await route.fulfill({ status: this.denialStatus, json: { error: { message: this.denialMessage } } }); return;
      }
      await route.fulfill({ json: { value: this.empty ? [] : [{
        fixture_name: "Synthetic only", fixture_owner: this.drift ? { wrong: "Synthetic" } : { fixture_label: "Synthetic label" },
      }] } });
    });
    return context;
  }
}
async function setup() {
  const directory = await mkdtemp(join(process.cwd(), ".yellow-runtime-test-"));
  const store = new Store(directory); await store.initialize();
  const runtime = new FixtureRuntime(store);
  const inv = inventory();
  inv.roles = [{ id: "reader-role", name: "Synthetic reader", attributes: { adx_anonymoususersrole: true } }];
  inv.permissions[0]!.roleIds = ["reader-role"];
  inv.permissions[0]!.attributes = { adx_read: true, adx_create: true };
  const target: Target = {
    ...targetInputSchema.parse({ name: "In-memory portal", environment: "uat", orgUrl: "https://test.crm.dynamics.com",
      siteUrl: "https://portal.example.invalid", siteId: randomUUID(), sourceMode: "local", sourcePath: directory }),
    id: randomUUID(), createdAt: new Date().toISOString(),
  };
  const profile: RoleProfile = { id: randomUUID(), targetId: target.id, name: "Synthetic anonymous reader", roleIds: ["reader-role"], anonymous: true, status: "ANONYMOUS" };
  const journey: Journey = { id: randomUUID(), targetId: target.id, profileId: profile.id, name: "Fixture dashboard",
    isolatedNonproductionData: false, steps: [{ action: "goto", path: "/" }, { action: "text", selector: "h1", text: "Fixture dashboard" }] };
  return { runtime, inv, target, profile, journey, directory };
}
const test = base.extend<{ portal: Awaited<ReturnType<typeof setup>> }>({
  portal: async ({}, use) => {
    const fixture = await setup();
    try { await use(fixture); }
    finally { await fixture.runtime.close(); await rm(fixture.directory, { recursive: true, force: true }); }
  },
});
test("runtime checks actual browser response paths and excluded columns while blocking unapproved writes", async ({ portal: fixture }) => {
  const checks = await fixture.runtime.verify(fixture.target, fixture.inv, scan(), [fixture.profile], [fixture.journey], true);
  assert.equal(checks.every(check => ["PASS", "SKIPPED"].includes(check.status)), true, JSON.stringify(checks));
  assert.equal(checks.some(check => check.name.startsWith("Excluded column:") && check.status === "PASS"), true);
  assert.equal(fixture.runtime.requests.some(request => request.method === "POST"), false);
  assert.equal(checks.some(check => check.message.includes("Synthetic label")), false);
  fixture.runtime.drift = true;
  const broken = await fixture.runtime.verify(fixture.target, fixture.inv, scan(), [fixture.profile], [fixture.journey], true);
  assert.equal(broken.some(check => check.status === "FAIL" && /nested response paths/.test(check.message)), true, JSON.stringify(broken));
  fixture.runtime.drift = false; fixture.runtime.empty = true;
  const empty = await fixture.runtime.verify(fixture.target, fixture.inv, scan(), [fixture.profile], [fixture.journey], true);
  assert.equal(empty.some(check => check.status === "UNVERIFIED" && /No records/.test(check.message)), true, JSON.stringify(empty));
});

test("mutation approval is per verification and route matches do not establish call-site coverage", async ({ portal: fixture }) => {
  const calls = scan();
  const mutation = structuredClone(calls.calls[0]!);
  mutation.id += ":create"; mutation.method = "POST"; mutation.url = "/_api/fixture_orders";
  mutation.columns = { fixture_order: ["fixture_name"] }; mutation.responsePaths = [];
  calls.calls.push(mutation);
  const secondMutation = structuredClone(mutation);
  secondMutation.id += ":other-caller";
  calls.calls.push(secondMutation);
  fixture.journey.isolatedNonproductionData = true;
  fixture.journey.steps = [
    { action: "goto", path: "/" }, { action: "click", selector: "button" }, { action: "text", selector: "#result", text: "Submitted" },
  ];
  const unapproved = await fixture.runtime.verify(fixture.target, fixture.inv, calls, [fixture.profile], [fixture.journey]);
  assert.equal(unapproved.some(check => check.name.includes("[journey:") && check.status === "SKIPPED"), true);
  assert.equal(fixture.runtime.requests.some(request => request.method === "POST"), false);
  const checks = await fixture.runtime.verify(fixture.target, fixture.inv, calls, [fixture.profile], [fixture.journey], false, undefined, true);
  assert.equal(checks.some(check => check.name.includes("[journey:") && check.status === "PASS"), true, JSON.stringify(checks));
  const mutationChecks = checks.filter(check => check.name.includes("[mutation:"));
  assert.equal(mutationChecks.length, 2);
  assert.equal(mutationChecks.every(check => check.status === "UNVERIFIED"), true, JSON.stringify(mutationChecks));
  assert.equal(fixture.runtime.requests.filter(request => request.method === "POST" && request.path === "/_api/fixture_orders").length, 1);
  fixture.runtime.requests = [];
  const readOnly = await fixture.runtime.verify(fixture.target, fixture.inv, calls, [fixture.profile], [fixture.journey], true, undefined, true);
  assert.equal(readOnly.some(check => check.name.includes("[journey:") && check.status === "SKIPPED"), true);
  assert.equal(fixture.runtime.requests.some(request => request.method === "POST"), false);
  fixture.runtime.requests = [];
  const production = await fixture.runtime.verify({ ...fixture.target, environment: "prod" }, fixture.inv, calls, [fixture.profile], [fixture.journey], false, undefined, true);
  assert.equal(production.some(check => check.name.includes("[journey:") && check.status === "SKIPPED"), true);
  assert.equal(fixture.runtime.requests.some(request => request.method === "POST"), false);
});

test("a failed journey cannot prove a mutation", async ({ portal: fixture }) => {
  const calls = scan();
  const mutation = structuredClone(calls.calls[0]!);
  mutation.id += ":create"; mutation.method = "POST"; mutation.url = "/_api/fixture_orders";
  mutation.columns = { fixture_order: ["fixture_name"] }; mutation.responsePaths = [];
  calls.calls.push(mutation);
  fixture.journey.isolatedNonproductionData = true;
  fixture.journey.steps = [
    { action: "click", selector: "button" }, { action: "text", selector: "#result", text: "Submitted" },
    { action: "goto", path: "https://other.example.invalid/" },
  ];
  const checks = await fixture.runtime.verify(fixture.target, fixture.inv, calls, [fixture.profile], [fixture.journey], false, undefined, true);
  assert.equal(checks.some(check => check.name.includes("[journey:") && check.status === "FAIL"), true, JSON.stringify(checks));
  assert.equal(fixture.runtime.requests.some(request => request.method === "POST" && request.path === "/_api/fixture_orders"), true);
  assert.equal(checks.find(check => check.name.includes("[mutation:"))?.status, "UNVERIFIED");
});

test("generic errors and expired sessions cannot pass excluded-column policy", async ({ portal: fixture }) => {
  for (const [status, message] of [
    [400, "Web API request error."], [403, "Permission denied."],
    [401, "Session expired; attribute access requires login."],
    [403, "CSRF token expired; column fixture_private not allowed."],
    [404, "Attribute fixture_private not found."],
  ] as const) {
    fixture.runtime.denialStatus = status; fixture.runtime.denialMessage = message;
    const checks = await fixture.runtime.verify(fixture.target, fixture.inv, scan(), [fixture.profile], [fixture.journey], true);
    const excluded = checks.filter(check => check.name.startsWith("Excluded column:"));
    assert.ok(excluded.length > 0, JSON.stringify(checks));
    assert.ok(excluded.every(check => check.status === "UNVERIFIED"), JSON.stringify(excluded));
  }
});
