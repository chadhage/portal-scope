import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { resolve, extname } from "node:path";
import { readdir } from "node:fs/promises";
import { build } from "vite";
import { chromium, expect } from "@playwright/test";
import { SourceMapConsumer } from "source-map-js";
import { inventory, scan, setFields } from "../fixtures/factory.ts";
import { makePlan } from "../cockpit/plan.ts";
import { journeySchema, summarize, type Mission, type Target } from "../cockpit/types.ts";

// Run with: node --test runtime/ui-browser-coverage.test.ts
// The build and its source maps stay in memory; the server listens on an ephemeral port.
test("isolated browser workflows and source-mapped V8 coverage", { timeout: 120_000 }, async () => {
  const built = await build({
    configFile: false, root: resolve("cockpit", "ui"), logLevel: "silent",
    define: { __PORTALSCOPE_BUILD__: JSON.stringify("coverage-test") },
    build: { write: false, sourcemap: true, minify: false },
  });
  assert(!Array.isArray(built) && "output" in built);
  const assets = new Map(built.output.map(item => ["/" + item.fileName, item.type === "asset" ? item.source : item.code]));
  const js = built.output.find(item => item.type === "chunk" && item.isEntry);
  assert(js && js.type === "chunk" && js.map, "entry bundle and source map must exist");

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
          capabilities: [{ name: "Fixture CLI", available: false, detail: "Not installed" }], historyDiagnostics: [] });
      }
      if (url.pathname === "/api/missions" && req.method === "POST") return reply(202, mission);
      if (url.pathname === `/api/missions/${mission.id}`) return reply(200, mission);
      if (url.pathname === `/api/missions/${mission.id}/approve`) {
        mission = { ...mission, status: "VERIFIED", phase: "verify",
          applied: plan.changes.map(c => ({ settingId: c.settingId, name: c.name, value: c.after, at: target.createdAt })),
          verification: { checkedAt: target.createdAt, scope: "synthetic", readBackPassed: true,
            securityUnchanged: true, gates: [], runtime: [{ name: "fixture check", profile: "fixture", status: "PASS", message: "Only fixture" }], complete: true } };
        return reply(200, mission);
      }
      if (url.pathname === `/api/missions/${mission.id}/evidence`) return reply(200, { fixture: true });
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
    const dialog = page.getByRole("dialog", { name: "Connect and analyze a website" });
    await dialog.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await dialog.getByRole("button", { name: "Discover websites" }).click();
    await dialog.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
    await expect(dialog.getByLabel("Website ID")).toHaveValue(target.siteId);
    await expect(dialog.getByLabel("Power Pages site URL")).toHaveValue(target.siteUrl);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await page.getByRole("button", { name: "Try synthetic mission", exact: true }).click();
    await expect(page.getByText("SYNTHETIC TRAINING / NOT LIVE EVIDENCE")).toBeVisible();
    await page.getByRole("navigation", { name: "Current mission" }).getByRole("button", { name: "Call sites & exceptions" }).click();
    await page.getByLabel("Filter call sites").fill("does-not-exist");
    await expect(page.getByText("No matching call sites.", { exact: false })).toBeVisible();
    await page.getByLabel("Filter call sites").fill("");
    await page.getByRole("button", { name: "Inspect / review" }).first().click();
    const review = page.getByRole("dialog", { name: "Inspect and resolve a source-bound caller" });
    await expect(review.locator("pre")).toContainText("fixture source");
    await review.getByRole("button", { name: "Close", exact: true }).click();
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
    await page.getByRole("button", { name: "Lock cockpit" }).click();
    await expect(page.getByRole("heading", { name: "Unlock your local cockpit" })).toBeVisible();
    assert.equal(await page.evaluate(() => sessionStorage.getItem("power-pages-cockpit-key")), null);
    rejectState = true;
    await page.evaluate(() => { location.hash = "key=expired"; });
    await expect(page.getByRole("alert")).toContainText("Expired test key");
    assert.equal(await page.evaluate(() => sessionStorage.getItem("power-pages-cockpit-key")), null);
    assert.deepEqual(errors, []);

    const coverage = await page.coverage.stopJSCoverage();
    const entries = coverage.filter(item => new URL(item.url).pathname === "/" + js.fileName);
    assert(entries.length, "Chromium did not report coverage for the entry bundle");
    const ranges = entries.map(entry => entry.functions.flatMap(fn => fn.ranges));
    const lines = js.code.split("\n");
    const starts: number[] = [];
    let offset = 0;
    for (const line of lines) { starts.push(offset); offset += line.length + 1; }
    const consumer = new SourceMapConsumer(js.map.toString());
    const mapped = new Map<string, Map<number, boolean>>();
    consumer.eachMapping(mapping => {
      if (!mapping.source || !mapping.originalLine || mapping.originalColumn == null) return;
      // These paths are relative to the in-memory dist/assets bundle.
      const file = /^\.\.\/\.\.\/(App\.tsx|main\.tsx)$/.exec(mapping.source.replaceAll("\\", "/"))?.[1];
      if (!file) return;
      const start = starts[mapping.generatedLine - 1];
      assert(start !== undefined, "Source-map position falls outside the generated bundle");
      const point = start + mapping.generatedColumn;
      const covered = ranges.some(scriptRanges => {
        const enclosing = scriptRanges.filter(range => range.startOffset <= point && point < range.endOffset)
          .sort((a, b) => (a.endOffset - a.startOffset) - (b.endOffset - b.startOffset) || a.count - b.count);
        return (enclosing[0]?.count ?? 0) > 0;
      });
      const sourceLines = mapped.get(file) ?? new Map<number, boolean>();
      sourceLines.set(mapping.originalLine, (sourceLines.get(mapping.originalLine) ?? false) || covered);
      mapped.set(file, sourceLines);
    });
    const sourceFiles = (await readdir(resolve("cockpit", "ui"))).filter(name => /\.[jt]sx?$/.test(name) && !name.endsWith(".d.ts"));
    let total = 0, hit = 0;
    for (const file of sourceFiles) {
      const mappedLines = mapped.get(file);
      assert(mappedLines?.size, `No source map entries for ${file}; refusing a misleading denominator`);
      const hits = [...mappedLines.values()].filter(Boolean).length;
      total += mappedLines.size; hit += hits;
      console.log(`COVERAGE ${file}: ${hits}/${mappedLines.size} mapped lines (${(100 * hits / mappedLines.size).toFixed(2)}%)`);
      assert(hits / mappedLines.size > 0.9, `${file} mapped-line coverage must exceed 90%`);
    }
    console.log(`COVERAGE cockpit/ui: ${hit}/${total} mapped lines (${(100 * hit / total).toFixed(2)}%)`);
    console.log("Metric: original source lines with at least one source-map segment whose generated offset was executed; not statement, branch, or function coverage.");
    console.log("Denominator excludes source lines without mappings; HTML and CSS are not measured.");
  } finally {
    await browser?.close();
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
  }
});
