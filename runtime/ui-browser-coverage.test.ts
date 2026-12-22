import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { extname } from "node:path";
import { readFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { inventory, scan, setFields } from "../fixtures/factory.ts";
import { makePlan } from "../cockpit/plan.ts";
import { journeySchema, summarize, type Mission, type Target } from "../cockpit/types.ts";
import { assertUiCoverage, buildCoverageUi } from "./ui-coverage-harness.ts";

// Run with: node --test runtime/ui-browser-coverage.test.ts
// The build and its source maps stay in memory; the server listens on an ephemeral port.
test("isolated browser workflows and source-mapped V8 coverage", { timeout: 120_000 }, async () => {
  const ui = await buildCoverageUi(false);
  const { assets } = ui;

  const target: Target = {
    id: "10000000-0000-4000-8000-000000000001", name: "Fixture website", environment: "uat",
    orgUrl: "https://fixture.crm.dynamics.com", siteUrl: "https://fixture.powerappsportals.com",
    siteId: "20000000-0000-4000-8000-000000000001", dataModel: "standard",
    sourceMode: "local", sourcePath: "C:\\fixture", credential: "azure-cli", monitorMinutes: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const inv = inventory();
  setFields(inv, "fixture_order", "*");
  const scanned = scan();
  const plan = makePlan(target, inv, scanned, [], true);
  assert(plan.changes.length);
  let mission: Mission = {
    id: "30000000-0000-4000-8000-000000000001", target, mode: "synthetic",
    status: "READY", phase: "approve", createdAt: target.createdAt, updatedAt: target.createdAt,
    inventory: inv, scan: scanned, plan, events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
  };
  const profile = { id: "40000000-0000-4000-8000-000000000001", targetId: target.id,
    name: "Anonymous fixture", roleIds: [], anonymous: true, status: "ANONYMOUS" };
  let profiles: typeof profile[] = [];
  let journeys: unknown[] = [];
  const requests: { path: string; body: unknown }[] = [];
  let rejectState = false;
  let reportDenied = true;
  let historyDiagnostics: { missionId: string; filename: string; code: string; message: string }[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith("/api/")) {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body: unknown = raw ? JSON.parse(raw) : undefined;
      requests.push({ path: url.pathname, body });
      if (url.pathname === "/api/state") {
        if (rejectState) return reply(401, { error: "Expired test key" });
        return reply(200, { targets: [target], missions: [summarize(mission)], profiles, journeys,
          capabilities: [{ name: "Fixture CLI", available: false, detail: "Not installed" }], historyDiagnostics });
      }
      if (url.pathname === "/api/targets" && req.method === "POST") return reply(201, target);
      if (url.pathname === "/api/missions" && req.method === "POST") {
        if (mission.status === "CANCELLED") mission = { ...mission, status: "READY", phase: "approve" };
        return reply(202, mission);
      }
      if (url.pathname === `/api/missions/${mission.id}`) return reply(200, mission);
      if (url.pathname === `/api/missions/${mission.id}/resolve`) return reply(200, mission);
      if (url.pathname === `/api/missions/${mission.id}/approve`) {
        mission = { ...mission, status: "VERIFIED", phase: "verify",
          applied: plan.changes.map(c => ({ settingId: c.settingId, name: c.name, value: c.after, at: target.createdAt })),
          verification: { checkedAt: target.createdAt, scope: "synthetic", readBackPassed: true,
            securityUnchanged: true, gates: [], runtime: [{ name: "fixture check", profile: "fixture", status: "PASS", message: "Only fixture" }], complete: true } };
        return reply(200, mission);
      }
      if (url.pathname === `/api/missions/${mission.id}/evidence`) return reply(200, { fixture: true });
      if (url.pathname === `/api/missions/${mission.id}/report`) {
        if (req.headers.authorization !== "Bearer test-key") return reply(401, { error: "Missing fixture key" });
        if (reportDenied) return reply(403, { error: "Report export denied by fixture" });
        res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<h1>CAB fixture report</h1>");
      }
      if (url.pathname === `/api/missions/${mission.id}/cancel`) {
        mission = { ...mission, status: "CANCELLED" };
        return reply(202, { requested: true });
      }
      if (url.pathname === `/api/missions/${mission.id}/verify`) return reply(200, mission);
      if (url.pathname === `/api/missions/${mission.id}/external-verify`) return reply(200, mission);
      if (url.pathname === `/api/missions/${mission.id}/snippet`) return reply(200, { file: "synthetic.js", firstLine: 1, text: "fixture source", hash: "a".repeat(64) });
      if (url.pathname === "/api/sites") return reply(200, { sites: [{ id: target.siteId, name: "Discovered fixture", dataModel: "standard", siteUrl: target.siteUrl }] });
      if (url.pathname === `/api/targets/${target.id}/watch`) {
        if (typeof body !== "object" || body === null || !("minutes" in body) || typeof body.minutes !== "number") {
          return reply(400, { error: "Expected numeric watch interval" });
        }
        target.monitorMinutes = body.minutes; return reply(200, target);
      }
      if (url.pathname === `/api/targets/${target.id}/profiles`) {
        profiles = [profile]; return reply(200, profile);
      }
      if (url.pathname === `/api/targets/${target.id}/journeys`) {
        const parsed = journeySchema.safeParse(body);
        if (!parsed.success) return reply(400, { error: "Invalid fixture journey" });
        const journey = { ...parsed.data, id: "50000000-0000-4000-8000-000000000001", targetId: target.id };
        journeys = [journey]; return reply(200, journey);
      }
      if (url.pathname === "/api/auth/login") return reply(500, { error: "Fixture sign-in failed" });
      return reply(404, { error: `Unexpected fixture request: ${url.pathname}` });
    }
    const path = url.pathname === "/" ? "/index.html" : url.pathname;
    const content = assets.get(path);
    if (content === undefined) { res.writeHead(404); res.end(); return; }
    const contentType = ({ ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json" } as Record<string, string>)[extname(path)] ?? "application/octet-stream";
    res.writeHead(200, { "Content-Type": contentType }); res.end(content);
  });
  await new Promise<void>(resolveListen => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, colorScheme: "light" });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto(origin);
    await expect(page.getByRole("heading", { name: "Unlock your local cockpit" })).toBeVisible();
    await page.getByText("Enter a private key manually").click();
    await page.getByLabel("Local access key").fill("test-key");
    await page.getByRole("button", { name: "Unlock cockpit" }).click();
    await expect(page.getByText("1 registered targets")).toBeVisible();
    await page.getByRole("button", { name: "Toggle color theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.getByRole("button", { name: "Connect website", exact: true }).click();
    const connection = page.getByRole("dialog", { name: "Connect and analyze a website" });
    await connection.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await connection.getByRole("button", { name: "Discover websites" }).click();
    await connection.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
    await expect(connection.getByLabel("Website ID")).toHaveValue(target.siteId);
    await expect(connection.getByLabel("Power Pages site URL")).toHaveValue(target.siteUrl);
    await connection.getByLabel("Target label").fill(target.name);
    await connection.getByLabel("Dedicated website source directory").fill(target.sourcePath!);
    await connection.getByRole("button", { name: "Connect & analyze" }).click();
    await expect(connection).not.toBeVisible();
    assert.deepEqual(requests.find(r => r.path === "/api/targets")?.body, {
      name: target.name, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId, environment: "uat",
      dataModel: "standard", sourceMode: "local", sourcePath: target.sourcePath, credential: "azure-cli", monitorMinutes: 0,
    });
    assert.deepEqual(requests.find(r => r.path === "/api/missions")?.body, { targetId: target.id });

    await page.getByRole("button", { name: "Try synthetic mission", exact: true }).click();
    await expect(page.getByText("SYNTHETIC TRAINING / NOT LIVE EVIDENCE")).toBeVisible();
    await page.getByRole("navigation", { name: "Current mission" }).getByRole("button", { name: "Call sites & exceptions" }).click();
    await page.getByLabel("Filter call sites").fill("does-not-exist");
    await expect(page.getByText("No matching call sites.", { exact: false })).toBeVisible();
    await page.getByLabel("Filter call sites").fill("");
    await page.getByRole("button", { name: "Inspect / review" }).first().click();
    const review = page.getByRole("dialog", { name: "Inspect and resolve a source-bound caller" });
    await expect(review.locator("pre")).toContainText("fixture source");
    await review.getByLabel("Entity set").selectOption("fixture_orders");
    await review.getByLabel("Actual API URL").fill("/_api/fixture_orders?$select=fixture_name");
    await review.getByLabel("Review evidence / explanation").fill("Confirmed the actual fixture request and columns.");
    await review.getByRole("checkbox").check();
    await review.getByRole("button", { name: "Save review & re-evaluate" }).click();
    await expect(review).not.toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/resolve"))?.body, {
      callId: scanned.calls[0]!.id, sourceHash: scanned.calls[0]!.sourceHash, kind: "resolve",
      url: "/_api/fixture_orders?$select=fixture_name", method: "GET", entitySet: "fixture_orders",
      columns: scanned.calls[0]!.columns, note: "Confirmed the actual fixture request and columns.", confirmed: true,
    });
    await page.getByRole("navigation", { name: "Current mission" }).getByRole("button", { name: "Change plans" }).click();
    await expect(page.getByText("Webapi/fixture_order/fields", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Review batch", exact: true }).click();
    const approval = page.getByRole("dialog", { name: "Approve synthetic simulation" });
    await approval.getByRole("checkbox").check();
    await approval.getByRole("button", { name: "Approve simulation" }).click();
    await expect(approval).not.toBeVisible();
    await expect.poll(() => requests.some(r => r.path.endsWith("/approve"))).toBe(true);
    const approveRequest = requests.find(r => r.path.endsWith("/approve"));
    assert.deepEqual(approveRequest?.body, { planHash: plan.hash, confirmed: true });
    await page.getByRole("navigation", { name: "Current mission" }).getByRole("button", { name: "Verification" }).click();
    await expect(page.getByText("fixture check")).toBeVisible();
    await expect(page.getByText("Only fixture")).toBeVisible();

    const nav = page.getByRole("navigation", { name: "Operations" });
    await nav.getByRole("button", { name: "Command center" }).click();
    const cab = page.getByRole("button", { name: "Download printable CAB report" });
    await cab.click();
    await expect(page.getByRole("alert")).toContainText("Report export denied by fixture");
    reportDenied = false;
    const html = page.waitForEvent("download");
    await cab.click();
    const report = await html;
    assert.equal(report.suggestedFilename(), `portalscope-${mission.id}-report.html`);
    assert.equal(await readFile(await report.path(), "utf8"), "<h1>CAB fixture report</h1>");
    const json = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download mission evidence" }).click();
    const evidence = await json;
    assert.equal(evidence.suggestedFilename(), `mission-${mission.id}-synthetic.json`);
    assert.deepEqual(JSON.parse(await readFile(await evidence.path(), "utf8")), { fixture: true });

    historyDiagnostics = [{ missionId: mission.id, filename: "fixture-record.json", code: "INVALID", message: "Invalid record" }];
    await expect(page.getByRole("alert")).toContainText("fixture-record.json");
    historyDiagnostics = [];
    await nav.getByRole("button", { name: "Connections & sessions" }).click();
    await page.getByRole("button", { name: "Watch every 30 min" }).click();
    await expect(page.getByRole("button", { name: "Stop watch" })).toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/watch"))?.body, { minutes: 30 });
    await page.getByRole("button", { name: "Sign in to Azure CLI" }).click();
    await expect(page.getByRole("alert")).toContainText("Fixture sign-in failed");
    await page.getByRole("button", { name: "Dismiss error" }).click();
    await page.getByRole("button", { name: "Add role session" }).click();
    const session = page.getByRole("dialog", { name: "Create a private verification session" });
    await session.getByLabel("Profile label").fill(profile.name);
    await session.getByLabel("Anonymous session / no sign-in browser").check();
    await session.getByRole("button", { name: "Create session" }).click();
    await expect(session).not.toBeVisible();
    await expect(page.getByRole("cell", { name: /Anonymous fixture/ })).toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/profiles"))?.body,
      { name: profile.name, roleIds: [], anonymous: true });
    await page.getByRole("button", { name: "Add journey" }).click();
    const journey = page.getByRole("dialog", { name: "Configure a reusable application journey" });
    await journey.getByLabel("Journey name").fill("Fixture journey");
    await journey.getByLabel("Journey steps (JSON)").fill("[]");
    await journey.getByRole("button", { name: "Save reusable journey" }).click();
    await expect(page.locator(".workspace .banner.error")).toHaveCount(1);
    assert.equal(requests.some(r => r.path.endsWith("/journeys")), false);
    await expect(journey).toBeVisible();
    await journey.getByLabel("Journey steps (JSON)").fill(JSON.stringify([{ action: "goto", path: "/" }, { action: "visible", selector: "#feature" }]));
    await journey.getByRole("button", { name: "Save reusable journey" }).click();
    await expect(journey).not.toBeVisible();
    await expect(page.getByText("Fixture journey", { exact: true })).toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/journeys"))?.body, {
      name: "Fixture journey", profileId: profile.id, isolatedNonproductionData: false,
      steps: [{ action: "goto", path: "/" }, { action: "visible", selector: "#feature" }],
    });
    await nav.getByRole("button", { name: "Mission history" }).click();
    await expect(page.getByText(mission.id.slice(0, 8), { exact: true })).toBeVisible();
    target.environment = "prod";
    const { verification: _verification, ...unverifiedMission } = mission;
    mission = { ...unverifiedMission, mode: "live", status: "READY", applied: [] };
    await page.getByRole("row").filter({ hasText: mission.id.slice(0, 8) }).getByRole("button", { name: "Open" }).click();
    await expect(page.getByText("LIVE BATCH / MANUAL ONLY")).toBeVisible();
    await page.getByRole("button", { name: "View manual batch" }).click();
    await expect(page.getByRole("heading", { name: "Manual handoff & recovery" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Review batch", exact: true })).toHaveCount(0);
    await page.getByLabel("External application description").fill("Mock declaration for a fixture only.");
    await page.getByLabel(`Type APPLY PROD ${target.siteId}`).fill(`APPLY PROD ${target.siteId}`);
    await page.getByRole("checkbox", { name: /I declare this exact plan/ }).check();
    await page.getByRole("button", { name: "Record declaration & verify" }).click();
    await expect.poll(() => requests.some(r => r.path.endsWith("/external-verify"))).toBe(true);
    assert.deepEqual(requests.find(r => r.path.endsWith("/external-verify"))?.body, {
      planHash: plan.hash, confirmed: true, note: "Mock declaration for a fixture only.",
      productionConfirmation: `APPLY PROD ${target.siteId}`,
    });
    mission = { ...mission, status: "VERIFYING", phase: "verify" };
    const stop = page.getByRole("button", { name: "Stop mission" });
    await expect(stop).toBeVisible();
    page.once("dialog", prompt => prompt.accept());
    await stop.click();
    const recollect = page.getByRole("button", { name: "Recollect" });
    await expect(recollect).toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/cancel"))?.body, { confirmed: true });
    await recollect.click();
    await expect(page.getByRole("button", { name: "View manual batch" })).toBeVisible();

    const guidedSwitch = page.getByRole("button", { name: "Guided mode", exact: true });
    const advancedSwitch = page.getByRole("button", { name: "Advanced mode", exact: true });
    const click = (name: string | RegExp) => page.getByRole("button", { name }).click();
    const walk = async (...names: (string | RegExp)[]) => { for (const name of names) await click(name); };
    const heading = (name: string) => page.getByRole("heading", { name, exact: true });
    const firstQuestion = heading("Does any Webapi/<table>/fields site setting have the value *?");
    const back = page.getByRole("button", { name: "Back", exact: true });
    const evidenceStrip = page.getByRole("region", { name: "Evidence in use" });
    const reason = page.locator(".guided-reason");
    const launches = () => requests.filter(r => r.path === "/api/missions").length;

    await expect(advancedSwitch).toHaveAttribute("aria-pressed", "true");
    await guidedSwitch.click();
    await expect(guidedSwitch).toHaveAttribute("aria-pressed", "true");
    await expect(advancedSwitch).toHaveAttribute("aria-pressed", "false");
    await expect(heading("Is your site affected by the Web API wildcard change?")).toBeVisible();
    await expect(evidenceStrip).toContainText("Fixture website");
    await expect(evidenceStrip).toContainText("prod");
    await expect(reason).toContainText("fixture_order");
    await expect(page.locator(".choice.suggested")).toContainText("Yes, at least one setting is *");
    await expect(back).toBeDisabled();
    await walk("Yes, at least one setting is *", "Yes, requests fail now");
    await expect(heading("Failing now")).toBeFocused();
    await expect(heading("1. Staying as-is and doing nothing")).toBeVisible();
    await expect(heading("2. Recommended action")).toBeVisible();
    await expect(page.locator(".guided")).not.toContainText(/RPN|FMEA|3\. Alternative/);
    await walk("Back", "Back");
    await expect(firstQuestion).toBeFocused();
    await expect(back).toBeDisabled();

    await walk("Yes, at least one setting is *", "No failure that I know of, and no extension", "Plan the migration", "Yes, I have all of it");
    await expect(heading("Analyze the callers")).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Your answers so far" })).toContainText("Yes, I have all of it");
    await click("Open call sites in Advanced mode");
    await expect(advancedSwitch).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByLabel("Filter call sites")).toBeVisible();
    await guidedSwitch.click();
    await expect(heading("Analyze the callers")).toBeVisible();
    await walk("Continue", "An explicit list in the site setting");
    await expect(heading("Explicit list")).toBeVisible();
    await click("Review the proposed settings in Advanced mode");
    await expect(page.locator(".breadcrumb")).toContainText("Advanced mode");
    await guidedSwitch.click();
    await click("Start over");
    await expect(firstQuestion).toBeVisible();

    await walk("Yes, at least one setting is *", "They work only because of an extension", "Plan the migration", "No, or only some of it");
    await expect(heading("Observe real requests")).toBeVisible();
    await click("Open connections and sessions in Advanced mode");
    await expect(heading("Connections & sessions")).toBeVisible();
    await guidedSwitch.click();
    await walk("Continue", "Both", "Continue", "Continue", "Yes, a column is missing");
    await expect(heading("Add only that column")).toBeVisible();
    await walk("Repeat the test", "Continue", /^No$/);
    await expect(heading("Deploy and validate")).toBeVisible();
    await walk("Continue", "Yes, still failing");
    await expect(heading("Troubleshoot")).toBeVisible();
    await walk("Back", "Back");
    const launchesBefore = launches();
    await click("Collect fresh evidence");
    await expect.poll(launches).toBe(launchesBefore + 1);
    assert.deepEqual(requests.filter(r => r.path === "/api/missions").at(-1)?.body, { targetId: target.id });
    await expect(firstQuestion).toBeVisible();

    mission = { ...mission, inventory: inventory() };
    await expect(reason).toContainText(/None of the \d+ recorded|contains no Webapi/);
    await click("No, none contains *");
    await expect(heading("Not affected by this deprecation")).toBeVisible();
    await page.locator(".guided-card .actions").getByRole("button", { name: "Start over" }).click();
    await expect(firstQuestion).toBeVisible();

    await click("Change evidence");
    await expect(page.getByText(/wildcard setting\(s\) flagged/)).toBeVisible();
    await click("Start the questions");
    await expect(page.getByText("Answering without PortalScope evidence.")).toBeVisible();
    await expect(reason).toHaveCount(0);
    await expect(page.locator(".choice.suggested")).toHaveCount(0);
    await click("Add evidence");
    await click("Use latest run");
    await expect(evidenceStrip).toContainText("Fixture website");
    mission = { ...mission, status: "COLLECTING" };
    await expect(page.getByText(/Collection is still running \(COLLECTING\)/)).toBeVisible();
    mission = { ...mission, status: "READY" };
    await expect(page.getByText(/Collection is still running/)).toHaveCount(0);

    await click("Change evidence");
    mission = { ...mission, mode: "synthetic" };
    await click("Try the synthetic example");
    await expect(page.getByText("SYNTHETIC TRAINING / NOT LIVE EVIDENCE")).toBeVisible();
    await expect(evidenceStrip).toContainText("SYNTHETIC");
    await click("Change evidence");
    await page.getByRole("button", { name: "Connect a website", exact: true }).click();
    const connectDialog = page.getByRole("dialog", { name: "Connect and analyze a website" });
    await expect(connectDialog).toBeVisible();
    await connectDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(connectDialog).not.toBeVisible();
    await advancedSwitch.click();
    await page.getByRole("button", { name: "Launch guided mode" }).click();
    await expect(guidedSwitch).toHaveAttribute("aria-pressed", "true");
    await expect(heading("Is your site affected by the Web API wildcard change?")).toBeVisible();
    await page.getByRole("button", { name: "Lock cockpit" }).click();
    await expect(page.getByRole("heading", { name: "Unlock your local cockpit" })).toBeVisible();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("power-pages-cockpit-key")), null);
    rejectState = true;
    await page.evaluate(() => { location.hash = "key=expired"; });
    await expect(page.getByRole("alert")).toContainText("Expired test key");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("power-pages-cockpit-key")), null);
    assert.deepEqual(errors, []);

    assertUiCoverage(ui, await page.coverage.stopJSCoverage(), ["App.tsx", "GuidedMode.tsx", "guided.ts", "main.tsx"], "local UI");
  } finally {
    await browser?.close();
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  }
});
