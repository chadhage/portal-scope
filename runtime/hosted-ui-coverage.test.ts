import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { makePlan } from "../cockpit/plan.ts";
import type { Mission, Resolution, Target, Verification } from "../cockpit/types.ts";
import { call, inventory, scan, setFields, sha } from "../fixtures/factory.ts";
import { assertUiCoverage, buildCoverageUi } from "./ui-coverage-harness.ts";

const createdAt = "2026-01-01T00:00:00.000Z";
const target: Target = {
  id: "10000000-0000-4000-8000-000000000001", name: "Approved fixture website", environment: "prod",
  orgUrl: "https://fixture.crm.dynamics.com", siteUrl: "https://fixture.example.test",
  siteId: "20000000-0000-4000-8000-000000000001", dataModel: "standard",
  sourceMode: "local", credential: "default", monitorMinutes: 0, createdAt,
};
const syntheticTarget: Target = { ...target, id: "10000000-0000-4000-8000-000000000002",
  name: "Synthetic fixture website", environment: "uat" };
const missionPath = (mission: Mission) => `/api/hosted/missions/${mission.id}`;
const api = "/api/hosted";
const signInUrl = "https://login.microsoftonline.com/30000000-0000-4000-8000-000000000001/oauth2/v2.0/authorize?state=fixture";
const callbackPath = `${api}/authorization/callback?state=fixture&code=mock-code`;
const prodConfirmation = `APPLY PROD ${target.siteId}`;

function mission(id: string, website: Target, mode: Mission["mode"]): Mission {
  return { id, target: website, mode, status: "QUEUED", phase: "collect", createdAt, updatedAt: createdAt,
    events: [], resolutions: [], applied: [], warnings: [], gitCommit: null };
}

function verification(scope: Verification["scope"], name: string, message: string): Verification {
  return { checkedAt: createdAt, scope, readBackPassed: true, securityUnchanged: true, gates: [],
    runtime: [{ name, profile: "Fixture", status: "PASS", message }], complete: scope === "synthetic" };
}

test("invite-only hosted browser workflows and source-mapped V8 coverage", { timeout: 120_000 }, async () => {
  const ui = await buildCoverageUi(true);
  const synthetic = mission("40000000-0000-4000-8000-000000000001", syntheticTarget, "synthetic");
  const syntheticInventory = inventory("uat");
  setFields(syntheticInventory, "fixture_order", "*");
  const syntheticPlan = makePlan(syntheticTarget, syntheticInventory, scan(), [], true);
  const live = mission("40000000-0000-4000-8000-000000000002", target, "live");
  const prior = mission("40000000-0000-4000-8000-000000000003", target, "live");
  const liveInventory = { ...inventory("prod"), orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId };
  const source = 'fetch("/_api/fixture_orders?$select=" + window.fixtureColumns);';
  const sourcePath = "site/scripts/orders.js";
  const sourceHash = sha(source);
  const finding = "Review the dynamic column selection.";
  const unresolved = { ...call(), id: `${sourcePath}:1:0`, file: sourcePath, sourceHash, status: "UNRESOLVED" as const,
    reasons: [finding], columns: {}, uses: [] };
  const uploaded = { ...scan([unresolved]), sourceRoot: "UPLOADED", sourceHash, files: [{ path: sourcePath, sha256: sourceHash }] };
  const review: Resolution = {
    kind: "resolve", callId: unresolved.id, sourceHash, method: "GET", url: "/_api/fixture_orders?$select=fixture_name",
    entitySet: "fixture_orders", columns: { fixture_order: ["fixture_name"] },
    note: "The fixture selects the order name.", confirmed: true,
  };
  const noChanges = makePlan(target, liveInventory, uploaded, [review]);
  setFields(liveInventory, "fixture_order", "*");
  const blockedPlan = makePlan(target, liveInventory, uploaded, []);
  const livePlan = makePlan(target, liveInventory, uploaded, [review]);
  const declarationNote = "The reviewed fixture fields were applied externally.";
  const evidence = JSON.stringify({ mission: { id: synthetic.id, mode: "synthetic" } });
  const report = "<!doctype html><h1>SYNTHETIC SIMULATION</h1>";

  const directory = await mkdtemp(".hosted-ui-coverage-");
  const posts: { path: string; body: unknown }[] = [];
  const missions = new Map<string, Mission>();
  const transitions = new Map<string, Mission>();
  let denial: "json" | "html" | undefined = "json";
  let delegated = false;
  let connected = false;
  let authorizationUrl = "https://unapproved.example.test/authorize";
  let transientPollError = true;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const send = (status: number, contentType: string, body: string | Uint8Array) => {
      res.writeHead(status, { "Content-Type": contentType, "Cache-Control": "no-store" });
      res.end(body);
    };
    const json = (status: number, body: unknown) => send(status, "application/json", JSON.stringify(body));
    const record = (next: Mission, status = 200) => {
      missions.set(next.id, next);
      json(status, next);
    };
    const transition = (current: Mission, next: Mission) => {
      transitions.set(current.id, next);
      record(current, 202);
    };
    if (path === `${api}/state` && req.method === "GET") {
      if (denial === "json") return json(403, { error: "This account does not have a fixture invitation." });
      if (denial === "html") return send(401, "text/html", "<p>Invitation expired</p>");
      return json(200, {
        profile: delegated ? "browser-verification" : "analysis",
        authorization: delegated ? "delegated" : "application",
        targets: delegated ? [{ ...target, connected }] : [],
        missions: [...missions.values()].map(({ id, target, status, createdAt }) => ({ id, target, status, createdAt })),
        incompleteHistory: !delegated,
      });
    }
    if (path === `${api}/authorization/callback` && req.method === "GET" && url.searchParams.toString() === "state=fixture&code=mock-code") {
      connected = true;
      res.writeHead(303, { Location: "/" }); res.end();
      return;
    }
    if (path === "/.auth/logout" && req.method === "GET") return send(200, "text/html", "<h1>Signed out of fixture pilot</h1>");
    if (req.method === "POST" && path.startsWith(`${api}/`)) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      posts.push({ path, body });
      if (path === `${api}/authorization`) return json(200, { url: authorizationUrl });
      if (path === `${api}/logout`) return json(200, { signedOut: true });
      if (path === `${api}/missions` && body.mode === "synthetic") {
        return transition(synthetic, { ...synthetic, status: "READY", phase: "approve", plan: syntheticPlan });
      }
      if (path === `${api}/missions` && body.mode === "live" && connected) {
        return transition(live, { ...live, status: "BLOCKED", phase: "plan", scan: uploaded, plan: blockedPlan });
      }
      if (path === missionPath(synthetic) && body.action === "simulate") {
        return transition({ ...synthetic, status: "APPLYING", phase: "apply" }, {
          ...synthetic, status: "VERIFIED", phase: "verify", plan: syntheticPlan,
          verification: verification("synthetic", "Fixture simulation", "No live settings were changed."),
        });
      }
      if (path === missionPath(live) && body.action === "resolve") {
        if (body.resolution.sourceHash !== sourceHash) return json(409, { error: "The source-bound review is stale." });
        return record({ ...live, status: "READY", phase: "approve", scan: uploaded, plan: livePlan, resolutions: [review] });
      }
      if (path === missionPath(live) && body.action === "verify") {
        if (body.declaration?.productionConfirmation !== prodConfirmation) return json(422, { error: `Production requires the exact confirmation: ${prodConfirmation}` });
        const external = { planHash: livePlan.hash, confirmedAt: createdAt, note: declarationNote };
        return transition({ ...live, status: "VERIFYING", phase: "verify", plan: livePlan, external }, {
          ...live, status: "CONFIG_VERIFIED", phase: "verify", plan: livePlan, external,
          verification: verification("configured-journeys", "Fixture read-only journey", "The order summary was visible."),
          events: [{ at: createdAt, phase: "verify", level: "info", message: "Recorded fixture read-back." }],
        });
      }
      return json(404, { error: `Unexpected fixture action on ${path}` });
    }
    if (req.method === "GET" && path.startsWith(`${api}/`)) {
      if (path === `${missionPath(synthetic)}/evidence`) return send(200, "application/json", evidence);
      if (path === `${missionPath(synthetic)}/report`) return send(200, "text/html", report);
      const current = missions.get(path.split("/").at(-1) ?? "");
      if (current && path === missionPath(current)) {
        if (current.id === synthetic.id && transientPollError) {
          transientPollError = false;
          return json(503, { error: "The fixture mission is temporarily unavailable." });
        }
        const next = transitions.get(current.id);
        transitions.delete(current.id);
        return record(next ?? current);
      }
      return json(404, { error: `Unexpected fixture request: ${path}` });
    }
    const asset = path === "/" ? "/index.html" : path;
    const content = ui.assets.get(asset);
    if (content === undefined) { res.writeHead(404); res.end(); return; }
    const contentTypes: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json" };
    send(200, contentTypes[extname(asset)] ?? "application/octet-stream", content);
  });
  try {
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    const address = server.address();
    assert(address && typeof address !== "string");
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ downloadsPath: resolve(directory) });
    const context = await browser.newContext({ acceptDownloads: true, serviceWorkers: "block" });
    const page = await context.newPage();
    const loginNavigations: string[] = [];
    const unexpectedNetwork: string[] = [];
    await context.route("**/*", route => {
      const url = route.request().url();
      if (url === signInUrl) {
        loginNavigations.push(url);
        return route.fulfill({ status: 302, headers: { location: `${origin}${callbackPath}` } });
      }
      if (new URL(url).origin === origin) return route.continue();
      unexpectedNetwork.push(url);
      return route.abort();
    });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.coverage.startJSCoverage();
    await page.goto(origin);
    const alert = page.getByRole("alert");
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    const trySynthetic = page.getByRole("button", { name: "Try synthetic mission" });
    const liveStatus = (status: string) => page.getByText(`Live, read-only · ${status}`, { exact: true });
    await expect(page.getByRole("heading", { name: "Power Pages column analysis" })).toBeVisible();
    await expect(page.getByText("PortalScope", { exact: true })).toBeVisible();
    const disclaimer = page.getByRole("contentinfo", { name: "Project disclaimer" });
    await expect(disclaimer.getByRole("link", { name: "Full disclaimer" })).toHaveAttribute("href", "/disclaimer.txt");
    await expect(disclaimer).toContainText("Build coverage-test");
    await expect(alert).toHaveText("This account does not have a fixture invitation.");
    await expect(trySynthetic).toBeDisabled();
    await expect(page.getByRole("heading", { name: "Your mission history" })).toHaveCount(0);
    denial = "html";
    await refresh.click();
    await expect(alert).toHaveText("PortalScope request denied (HTTP 401). Check your invitation or sign in again.");
    denial = undefined;
    await refresh.click();
    await expect(alert).toHaveCount(0);
    await expect(page.getByText("Read-only analysis and configuration read-back · Dataverse application identity")).toBeVisible();
    await expect(page.getByText("Your invitation does not include access to any live target.")).toBeVisible();
    await expect(page.getByText("Mission history is incomplete. Do not rely on it for sign-off.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Collect and plan" })).toBeDisabled();

    await trySynthetic.click();
    await expect(page.getByText("Synthetic · QUEUED", { exact: true })).toBeVisible();
    await expect(trySynthetic).toBeDisabled();
    await expect(alert).toHaveText("The fixture mission is temporarily unavailable.");
    await expect(page.getByText("Synthetic · READY", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /Synthetic fixture website · READY/ })).toBeEnabled();
    await page.getByRole("button", { name: "Approve synthetic simulation" }).click();
    await expect(page.getByText("Synthetic · VERIFIED", { exact: true })).toBeVisible();
    await expect(page.getByText("No live settings were changed.", { exact: false })).toBeVisible();
    for (const [label, filename, endpoint, content] of [
      ["Download evidence", `portalscope-${synthetic.id}.json`, "evidence", evidence],
      ["Download printable CAB report", `portalscope-${synthetic.id}-report.html`, "report", report],
    ] as const) {
      const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: label }).click()]);
      assert.equal(download.suggestedFilename(), filename);
      assert.equal(download.url(), `${origin}${missionPath(synthetic)}/${endpoint}`);
      const stream = await download.createReadStream();
      stream.setEncoding("utf8");
      let actual = "";
      for await (const chunk of stream) actual += chunk;
      assert.equal(actual, content);
    }

    delegated = true;
    missions.set(prior.id, { ...prior, status: "FAILED", phase: "verify", plan: noChanges,
      error: "Earlier fixture verification was interrupted." });
    await refresh.click();
    await expect(page.getByText("Read-only analysis and hosted browser verification · Delegated Dataverse sign-in")).toBeVisible();
    await page.getByRole("button", { name: /Approved fixture website · FAILED/ }).click();
    await expect(alert).toHaveText("Earlier fixture verification was interrupted.");
    await expect(page.getByText("No settings changes proposed.")).toBeVisible();
    const approvedTarget = page.getByLabel("Approved target");
    const connect = page.getByRole("button", { name: "Connect to Dataverse" });
    const collect = page.getByRole("button", { name: "Collect and plan" });
    await approvedTarget.selectOption(target.id);
    await expect(page.getByText(`${target.orgUrl} · ${target.siteUrl}`)).toBeVisible();
    await expect(collect).toBeDisabled();
    await connect.click();
    await expect(alert.filter({ hasText: "Invalid authorization endpoint." })).toBeVisible();
    assert.deepEqual(loginNavigations, []);
    // Authentication navigates away from the document; preserve its coverage before the redirect.
    const coverage = await page.coverage.stopJSCoverage();
    authorizationUrl = signInUrl;
    await connect.click();
    await expect.poll(() => connected).toBe(true);
    await expect(approvedTarget).toHaveValue("");
    await page.coverage.startJSCoverage();
    await approvedTarget.selectOption(target.id);
    await expect(connect).toHaveCount(0);
    assert.deepEqual(loginNavigations, [signInUrl]);

    const oversized = join(directory, "oversized");
    const website = join(directory, "site");
    await mkdir(oversized);
    await mkdir(join(website, "scripts"), { recursive: true });
    await writeFile(join(oversized, "too-big.js"), Buffer.alloc(512 * 1024 + 1));
    await writeFile(join(website, "scripts", "orders.js"), source);
    const sourceInput = page.getByLabel("Dedicated website source folder");
    await sourceInput.setInputFiles(oversized);
    await collect.click();
    await expect(alert).toHaveText("Select 1–250 source files, at most 512 KiB per file and 2 MiB in total.");
    await sourceInput.setInputFiles(website);
    await collect.click();
    await expect(liveStatus("BLOCKED")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Blocking findings" })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: finding }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Run verification" })).toHaveCount(0);
    await page.getByText("Source-bound call IDs and hashes").click();
    await expect(page.getByText(sourceHash, { exact: true })).toBeVisible();
    const reviewInput = page.getByLabel("Source-bound review JSON");
    const recordReview = page.getByRole("button", { name: "Record review" });
    await reviewInput.fill("{}");
    await recordReview.click();
    await expect(alert).toContainText("callId");
    const staleReview = { ...review, sourceHash: "0".repeat(64) };
    await reviewInput.fill(JSON.stringify(staleReview));
    await recordReview.click();
    await expect(alert).toHaveText("The source-bound review is stale.");
    await reviewInput.fill(JSON.stringify({ ...review, kind: undefined, note: `  ${review.note}  ` }));
    await recordReview.click();
    await expect(liveStatus("READY")).toBeVisible();
    await expect(page.getByText("Webapi/fixture_order/fields", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Approve synthetic simulation" })).toHaveCount(0);

    const roleIds = ["50000000-0000-4000-8000-000000000001", "50000000-0000-4000-8000-000000000002"];
    const storageState = { cookies: [], origins: [{ origin: target.siteUrl, localStorage: [{ name: "fixture", value: "test-only" }] }] };
    const journey = { name: "Read order summary", steps: [{ action: "goto", path: "/" }, { action: "visible", selector: "#orders" }] };
    const file = (name: string, value: unknown) => ({ name, mimeType: "application/json", buffer: Buffer.from(JSON.stringify(value)) });
    await page.getByLabel("Describe the exact settings applied externally").fill(`  ${declarationNote}  `);
    await page.getByRole("checkbox", { name: "I confirm the reviewed settings were applied externally." }).check();
    const confirmation = page.getByLabel(`Type ${prodConfirmation}`);
    await confirmation.fill("APPLY PROD WRONG-SITE");
    await page.getByLabel("Declared web role IDs (optional)").fill(`  ${roleIds.join(",  ")}  `);
    await page.getByLabel("Approved, host-scoped Playwright session (optional)").setInputFiles(file("session.json", storageState));
    const journeyInput = page.getByLabel("Read-only journey JSON (optional)");
    const verify = page.getByRole("button", { name: "Run verification" });
    await journeyInput.setInputFiles(file("large-journey.json", "x".repeat(64 * 1024)));
    await verify.click();
    await expect(alert).toHaveText("The browser input file is too large.");
    await journeyInput.setInputFiles(file("journey.json", journey));
    await verify.click();
    await expect(alert).toHaveText(`Production requires the exact confirmation: ${prodConfirmation}`);
    await confirmation.fill(prodConfirmation);
    await verify.click();
    await expect(liveStatus("CONFIG_VERIFIED")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Recorded verification" })).toBeVisible();
    await expect(page.getByText("PASS · Fixture read-only journey")).toBeVisible();
    await expect(page.getByText("Recorded fixture read-back.")).toBeVisible();
    await expect(confirmation).toHaveCount(0);

    coverage.push(...await page.coverage.stopJSCoverage());
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Signed out of fixture pilot" })).toBeVisible();
    const verifyRequest = (productionConfirmation: string) => ({
      action: "verify", roleIds, storageState, journey,
      declaration: { planHash: livePlan.hash, note: declarationNote, confirmed: true, productionConfirmation },
    });
    assert.deepEqual(posts, [
      { path: `${api}/missions`, body: { mode: "synthetic" } },
      { path: missionPath(synthetic), body: { action: "simulate", planHash: syntheticPlan.hash } },
      { path: `${api}/authorization`, body: { targetId: target.id } },
      { path: `${api}/authorization`, body: { targetId: target.id } },
      { path: `${api}/missions`, body: { mode: "live", targetId: target.id, files: [{ path: sourcePath, text: source }] } },
      { path: missionPath(live), body: { action: "resolve", resolution: staleReview } },
      { path: missionPath(live), body: { action: "resolve", resolution: review } },
      { path: missionPath(live), body: verifyRequest("APPLY PROD WRONG-SITE") },
      { path: missionPath(live), body: verifyRequest(prodConfirmation) },
      { path: `${api}/logout`, body: {} },
    ]);
    assert.deepEqual(unexpectedNetwork, []);
    assert.deepEqual(errors, []);
    assertUiCoverage(ui, coverage, ["HostedApp.tsx"], "hosted UI");
    assertUiCoverage(ui, coverage, ["main.tsx", "App.tsx"], "hosted entrypoint and shared components");
  } finally {
    try { await browser?.close(); }
    finally {
      try {
        if (server.listening) await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
      } finally { await rm(directory, { force: true, recursive: true }); }
    }
  }
});
