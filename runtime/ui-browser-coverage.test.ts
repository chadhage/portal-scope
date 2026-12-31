import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { extname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { chromium, expect } from "@playwright/test";
import { z } from "zod";
import { inventory, scan, setFields } from "../fixtures/factory.ts";
import { startCockpit } from "../cockpit/server.ts";
import type { DiscoveryResult } from "../cockpit/collect.ts";
import type { AdministrativeInventoryRecord } from "../cockpit/register.ts";
import { SIGN_OFF_STATEMENT } from "../cockpit/scope-contract.ts";
import { makePlan } from "../cockpit/plan.ts";
import { journeySchema, summarize, targetInputSchema, targetUpdateInputSchema, type Mission, type Target } from "../cockpit/types.ts";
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
  let loginSucceeds = false;
  const editableTarget: Target = {
    ...target, id: "10000000-0000-4000-8000-000000000002", name: "Editable fixture",
    siteId: "20000000-0000-4000-8000-000000000003", siteUrl: "https://editable.powerappsportals.com",
    sourcePath: "C:\\fixture\\editable",
  };
  const lockedTarget: Target = {
    ...target, id: "10000000-0000-4000-8000-000000000003", name: "Locked fixture",
    siteId: "20000000-0000-4000-8000-000000000004", siteUrl: "https://locked.powerappsportals.com",
    sourcePath: "C:\\fixture\\locked",
  };
  const targets: Target[] = [target];
  const administrativeSiteId = "20000000-0000-4000-8000-000000000002";
  const administrativeRecordId = "60000000-0000-4000-8000-000000000001";
  const missingAdministrativeSite = { id: administrativeSiteId, name: "Unregistered fixture site", dataModel: "enhanced" as const };
  const importedSites = [
    { id: target.siteId, name: target.name, dataModel: "standard" as const, siteUrl: target.siteUrl },
    missingAdministrativeSite,
  ];
  const administrativeRecord = {
    id: administrativeRecordId, receivedAt: target.createdAt, independentVerification: "UNVERIFIED" as const,
    manifest: { contractVersion: 1 as const, orgUrl: target.orgUrl, environment: "uat" as const, source: "pac" as const,
      capturedAt: target.createdAt, evidenceReference: "Fixture only; no tenant evidence", sites: importedSites },
  };
  const administrativeAssessment = {
    id: "60000000-0000-4000-8000-000000000002", historicalSnapshot: true,
    notice: "Historical fixture comparison only.", unresolvedTargets: [],
    assessment: {
      environment: "uat", discovery: { status: "unknown", sites: [importedSites[0]], reason: "Registered targets only." },
      status: "incomplete", wildcardStatus: "unknown", sites: [], reasons: ["Registered targets are not complete discovery."],
      reconciliation: {
        status: "mismatch", administrativeSiteCount: 2, discoveredSiteCount: 1,
        missing: [missingAdministrativeSite], extra: [], duplicateAdministrativeSites: [], duplicateDiscoveredSites: [],
        excluded: [], hostnameDifferences: [], reasons: ["An administrative site is missing from registered targets."],
      },
      assurance: "supplied-evidence-only", authoritative: false,
      counts: {
        administrativeListed: 2, administrativeUnique: 2, discoveredListed: 1, discoveredUnique: 1, denominator: 2,
        collected: 1, complete: 0, failed: 0, unassessed: 1, excluded: 0, wildcardPresent: 0, wildcardAbsent: 0,
        wildcardUnknown: 2, missing: 1, extra: 0, duplicateAdministrativeIdentities: 0,
        duplicateDiscoveredIdentities: 0, duplicateOutcomeIdentities: 0, outcomeRows: 1, undiscoveredOutcomeIdentities: 0,
      },
    },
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
  let targetLockMission: Mission | undefined;
  const profile = { id: "40000000-0000-4000-8000-000000000001", targetId: target.id,
    name: "Anonymous fixture", roleIds: [], anonymous: true, status: "ANONYMOUS" };
  let profiles: typeof profile[] = [];
  let journeys: unknown[] = [];
  const requests: { path: string; method: string; body: unknown }[] = [];
  const sourceImportId = "70000000-0000-4000-8000-000000000001";
  const sourceDirectory = await mkdtemp(resolve(".ui-connect-source-"));
  await writeFile(join(sourceDirectory, "site.js"), "fetch('/_api/contacts?$select=firstname');");
  let rejectState = false;
  let reportDenied = true;
  let historyDiagnostics: { missionId: string; filename: string; code: string; message: string }[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith("/api/")) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      const raw = Buffer.concat(chunks);
      const body: unknown = req.headers["content-type"] === "application/octet-stream"
        ? raw.toString("utf8") : raw.length ? JSON.parse(raw.toString("utf8")) : undefined;
      requests.push({ path: url.pathname, method: req.method ?? "GET", body });
      if (url.pathname === "/api/state") {
        if (rejectState) return reply(401, { error: "Expired test key" });
        return reply(200, { targets, missions: [summarize(mission), ...(targetLockMission ? [summarize(targetLockMission)] : [])], profiles, journeys,
          capabilities: [{ name: "Fixture CLI", available: false, detail: "Not installed" }], historyDiagnostics });
      }
      if (url.pathname === "/api/discovery-snapshots") return reply(200, { records: [], notice: "Fixture only." });
      if (url.pathname === "/api/administrative-inventories" && req.method === "GET") {
        return reply(200, { records: [administrativeRecord], notice: "Fixture only." });
      }
      if (url.pathname === "/api/administrative-inventories" && req.method === "POST") {
        return reply(201, administrativeRecord);
      }
      if (url.pathname === "/api/environment-assessments" && req.method === "POST") {
        return reply(201, administrativeAssessment);
      }
      if (url.pathname === "/api/source-imports" && req.method === "POST") return reply(201, { id: sourceImportId });
      if (url.pathname === `/api/source-imports/${sourceImportId}` && req.method === "PUT") return reply(201, { uploaded: true });
      if (url.pathname === "/api/workspaces" && req.method === "POST") return reply(201, { directory: "C:\\work\\fixture", notice: "Fixture workspace." });
      if (url.pathname === "/api/targets" && req.method === "POST") return reply(201, target);
      const managedTarget = /^\/api\/targets\/([a-f0-9-]+)$/.exec(url.pathname);
      if (managedTarget && req.method === "PUT") {
        const index = targets.findIndex(item => item.id === managedTarget[1]);
        if (index < 0) return reply(404, { error: "Target not found" });
        const update = targetUpdateInputSchema.parse(body);
        const existing = targets[index]!;
        const updated: Target = { ...existing, ...update,
          tenantId: update.tenantId ?? undefined, siteVersion: update.siteVersion ?? undefined,
          siteVersionEvidence: update.siteVersionEvidence ?? undefined };
        targets[index] = updated;
        return reply(200, updated);
      }
      if (managedTarget && req.method === "DELETE") {
        const index = targets.findIndex(item => item.id === managedTarget[1]);
        if (index < 0) return reply(404, { error: "Target not found" });
        targets.splice(index, 1);
        return reply(200, { deleted: true, targetId: managedTarget[1], missionsDeleted: 0,
          profilesDeleted: 0, journeysDeleted: 0, sourceCleanup: "retained" });
      }
      if (url.pathname === "/api/missions" && req.method === "POST") {
        if (mission.status === "CANCELLED") mission = { ...mission, status: "READY", phase: "approve" };
        return reply(202, mission);
      }
      const localAction = new RegExp(`^/api/missions/${mission.id}/local/(review|apply|verify|complete|commit|remotes|push)$`).exec(url.pathname);
      if (localAction) {
        const action = localAction[1];
        if (action === "remotes") return reply(200, { remotes: ["origin"] });
        const input = z.object({ confirmed: z.literal(true) }).passthrough().parse(body);
        const local: NonNullable<Mission["local"]> = mission.local ?? { state: "REVIEWING", reviews: [], files: [] };
        if (action === "review") {
          const review = z.object({ settingId: z.string(), planHash: z.string(), columns: z.array(z.string()) }).parse(input);
          local.reviews = [{ ...review, reviewedAt: target.createdAt }];
        } else if (action === "apply") {
          local.state = "APPLIED";
          local.files = [{ path: "setting.yml", beforeHash: "a".repeat(64), afterHash: "b".repeat(64),
            settingId: plan.changes[0]!.settingId, name: plan.changes[0]!.name, value: plan.changes[0]!.after, cleanBefore: true }];
          local.sourceHashAfter = "c".repeat(64);
        } else if (action === "verify") local.verifiedAt = target.createdAt;
        else if (action === "commit") local.commit = "d".repeat(40);
        else if (action === "push") local.pushedAt = target.createdAt;
        else if (action === "complete") local.completedAt = target.createdAt;
        mission = { ...mission, local };
        return reply(200, mission);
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
      if (url.pathname === "/api/sites") return reply(200, { sites: [
        { id: target.siteId, name: "Discovered fixture", dataModel: "standard", siteUrl: target.siteUrl },
        { id: administrativeSiteId, name: "Enhanced fixture", dataModel: "enhanced" },
      ] });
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
      if (url.pathname === "/api/auth/login") return loginSucceeds
        ? reply(200, { signedIn: true, notice: "Fixture sign-in completed." })
        : reply(500, { error: "Fixture sign-in failed" });
      if (url.pathname === "/api/auth/pac-login") return reply(200, { signedIn: true, notice: "Fixture PAC sign-in completed." });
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

    targets.push(editableTarget, lockedTarget);
    targetLockMission = {
      id: randomUUID(), target: lockedTarget, mode: "live", status: "READY", phase: "approve",
      createdAt: lockedTarget.createdAt, updatedAt: lockedTarget.createdAt,
      events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
    };
    await expect(page.getByText("3 registered targets")).toBeVisible();
    await page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Connections & sessions" }).click();
    const targetPanel = page.locator("section.panel").filter({ has: page.getByRole("heading", { name: "Connected websites & read-only watch" }) });
    const editableRow = targetPanel.locator("tr").filter({ hasText: editableTarget.name });
    await editableRow.getByRole("button", { name: "Edit" }).click();
    const editDialog = page.getByRole("dialog", { name: "Edit target" });
    await editDialog.getByLabel("Target label").fill("Updated fixture");
    await editDialog.getByRole("button", { name: "Save target" }).click();
    await expect(editDialog).not.toBeVisible();
    const updatedRow = targetPanel.locator("tr").filter({ hasText: "Updated fixture" });
    await expect(updatedRow).toBeVisible();
    const lockedRow = targetPanel.locator("tr").filter({ hasText: lockedTarget.name });
    await expect(lockedRow.getByRole("button", { name: "Edit" })).toBeDisabled();
    await expect(lockedRow.getByRole("button", { name: "Delete" })).toBeDisabled();
    await updatedRow.getByRole("button", { name: "Delete" }).click();
    const deleteDialog = page.getByRole("dialog", { name: "Delete target and associated data" });
    await deleteDialog.getByRole("checkbox").check();
    await deleteDialog.getByRole("button", { name: "Delete target", exact: true }).click();
    await expect(deleteDialog).not.toBeVisible();
    await expect(page.getByText("2 registered targets")).toBeVisible();
    await page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Command center" }).click();

    await page.getByRole("button", { name: "Connect website", exact: true }).click();
    const connection = page.getByRole("dialog", { name: "Connect and analyze a website" });
    await connection.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await connection.getByRole("button", { name: "Discover websites" }).click();
    const discoveredWebsite = connection.getByLabel("Discovered website");
    await discoveredWebsite.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(discoveredWebsite).toHaveValue(`${target.siteId}:standard`);
    await expect(connection.getByLabel("Website ID")).toHaveValue(target.siteId);
    await expect(connection.getByLabel("Power Pages site URL")).toHaveValue(target.siteUrl);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(discoveredWebsite).toHaveValue(`${administrativeSiteId}:enhanced`);
    await expect(connection.getByLabel("Website ID")).toHaveValue(administrativeSiteId);
    await expect(connection.getByLabel("Data model")).toHaveValue("enhanced");
    await expect(connection.getByLabel("Power Pages site URL")).toHaveValue("");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(discoveredWebsite).toHaveValue(`${target.siteId}:standard`);
    await expect(connection.getByLabel("Website ID")).toHaveValue(target.siteId);
    await expect(connection.getByLabel("Data model")).toHaveValue("standard");
    await expect(connection.getByLabel("Power Pages site URL")).toHaveValue(target.siteUrl);
    await connection.getByLabel("Target label").fill(target.name);
    await connection.getByLabel("How will you obtain the source?").selectOption("site");
    await connection.getByRole("button", { name: "Sign in to Power Platform CLI" }).click();
    await expect(connection.getByText("Fixture PAC sign-in completed.")).toBeVisible();
    assert.deepEqual(requests.find(r => r.path === "/api/auth/pac-login")?.body, { confirmed: true, orgUrl: target.orgUrl });
    await connection.getByLabel("How will you obtain the source?").selectOption("existing");
    await connection.getByLabel("Absolute working-directory path").fill("C:\\work\\fixture");
    await connection.getByRole("button", { name: "Prepare working directory" }).click();
    await expect(connection.getByText(/Fixture workspace/)).toBeVisible();
    assert.deepEqual(requests.find(r => r.path === "/api/workspaces")?.body, { kind: "existing", directory: "C:\\work\\fixture" });
    await connection.getByRole("button", { name: "Connect & analyze" }).click();
    await expect(connection).not.toBeVisible();
    assert.deepEqual(requests.find(r => r.path === "/api/targets")?.body, {
      name: target.name, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId, environment: "uat",
      dataModel: "standard", sourceMode: "local", sourcePath: "C:\\work\\fixture", credential: "azure-cli", monitorMinutes: 0,
    });
    await page.getByRole("button", { name: "Connect website", exact: true }).click();
    await connection.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await connection.getByRole("button", { name: "Discover websites" }).click();
    await connection.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
    await connection.getByLabel("Target label").fill(target.name);
    await connection.getByLabel("How will you obtain the source?").selectOption("upload");
    await connection.locator('input[webkitdirectory]').setInputFiles(sourceDirectory);
    await connection.getByRole("button", { name: "Connect & analyze" }).click();
    await expect(connection).not.toBeVisible();
    assert.deepEqual(requests.filter(r => r.path === "/api/targets").at(-1)?.body, {
      name: target.name, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId, environment: "uat",
      dataModel: "standard", sourceMode: "local", sourceImportId, credential: "azure-cli", monitorMinutes: 0,
    });
    assert.equal(requests.find(r => r.path === `/api/source-imports/${sourceImportId}`)?.body, "fetch('/_api/contacts?$select=firstname');");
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
    await nav.getByRole("button", { name: "Scope reconciliation" }).click();
    await expect(page.getByRole("heading", { name: "Scope reconciliation" })).toBeVisible();
    await expect(page.getByText("COMPARISON ONLY — NOT VERIFIED DISCOVERY")).toBeVisible();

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
    const watchRow = targetPanel.locator("tr").filter({ hasText: target.name });
    await watchRow.getByRole("button", { name: "Watch every 30 min" }).click();
    await expect(page.getByRole("button", { name: "Stop watch" })).toBeVisible();
    assert.deepEqual(requests.find(r => r.path.endsWith("/watch"))?.body, { minutes: 30 });
    await page.getByRole("button", { name: "Sign in to Azure CLI" }).click();
    await expect(page.getByRole("alert")).toContainText("Fixture sign-in failed");
    await page.getByRole("button", { name: "Dismiss error" }).click();
    loginSucceeds = true;
    await page.getByRole("button", { name: "Sign in to Azure CLI" }).click();
    await expect(page.getByRole("status")).toContainText("Fixture sign-in completed.");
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
    const savedMission = mission;
    mission = { ...mission, mode: "live", status: "READY", phase: "approve", plan };
    await expect(page.getByRole("heading", { name: "Review the Web API wildcard" })).toBeVisible();
    const settingReview = page.locator("form").filter({ has: page.getByRole("heading", { name: /Webapi\/fixture_order\/fields/ }) });
    await settingReview.getByLabel("I reviewed the selected columns and understand the coverage limits.").check();
    await settingReview.getByRole("button", { name: "Save review" }).click();
    await expect(settingReview).toContainText("REVIEWED");
    await page.getByLabel("I approve these local file changes; this does not deploy them.").check();
    await page.getByRole("button", { name: "Apply changes locally" }).click();
    await expect(page.getByText(/setting.yml: Webapi/)).toBeVisible();
    await page.getByRole("button", { name: "Verify local files" }).click();
    await expect(page.getByText(/Local files verified/)).toBeVisible();
    await page.getByLabel("I reviewed the files and want to commit them.").check();
    await page.getByRole("button", { name: "Commit changes" }).click();
    await expect(page.getByText(/Commit:/)).toBeVisible();
    await page.getByRole("button", { name: "Find Git remotes" }).click();
    await page.getByLabel("I confirm this push to the selected remote.").check();
    await page.getByRole("button", { name: "Push changes" }).click();
    await expect(page.getByText(/Push recorded/)).toBeVisible();
    await page.getByLabel("I declare my local review complete; deployment and runtime coverage are not implied.").check();
    await page.getByRole("button", { name: "Declare done" }).click();
    await expect(page.getByText(/Local completion declared/)).toBeVisible();
    mission = savedMission;
    await page.getByRole("button", { name: "Open the optional decision guide" }).click();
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

    const withSource = mission;
    const emptyScan = { ...scanned, files: [], calls: [] };
    mission = { ...mission, status: "BLOCKED", scan: emptyScan, plan: makePlan(target, inv, emptyScan, []) };
    await expect(evidenceStrip).toContainText("0 source file(s), 0 call site(s) scanned.");
    await walk("Yes, at least one setting is *", "No failure that I know of, and no extension", "Plan the migration");
    await expect(reason).toContainText("No source files are recorded for this run");
    await expect(page.locator(".choice.suggested")).toContainText("No, or only some of it");
    await click("No, or only some of it");
    await expect(heading("Observe real requests")).toBeVisible();
    await click("Start over");
    mission = withSource;

    mission = { ...mission, inventory: inventory() };
    await expect(reason).toContainText(/None of the \d+ recorded|contains no Webapi/);
    await click("No, none contains *");
    await expect(heading("Not affected by this deprecation")).toBeVisible();
    await page.locator(".guided-card .actions").getByRole("button", { name: "Start over" }).click();
    await expect(firstQuestion).toBeVisible();

    await click("Change evidence");
    await expect(page.getByText(/1 wildcard setting\(s\) flagged/)).toBeVisible();
    await click("Start the questions");
    await expect(page.getByText("Answering without PortalScope evidence.")).toBeVisible();
    await expect(reason).toHaveCount(0);
    await expect(page.locator(".choice.suggested")).toHaveCount(0);
    await click("Add evidence");
    await page.locator(".guided-row").filter({ hasText: target.name }).getByRole("button", { name: "Use latest run" }).click();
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
    await expect(connectDialog.getByText("Step 1 of 4")).toBeVisible();
    await expect(connectDialog.getByLabel("Target label")).not.toBeVisible();
    await expect(connectDialog.getByRole("button", { name: "Discover websites" })).not.toBeVisible();
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByRole("alert")).toContainText("valid Dataverse organization URL");
    await connectDialog.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await connectDialog.getByRole("button", { name: "Sign in to Azure CLI" }).click();
    await expect(connectDialog.getByText("Fixture sign-in completed.")).toBeVisible();
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByRole("heading", { name: "Choose your website" })).toBeFocused();
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByRole("alert")).toContainText("Select a website");
    await connectDialog.getByRole("button", { name: "Discover websites" }).click();
    await connectDialog.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
    await connectDialog.getByRole("button", { name: "Back" }).click();
    await connectDialog.getByLabel("Dataverse organization URL").fill("https://other.crm.dynamics.com");
    await connectDialog.getByLabel("Dataverse organization URL").fill(target.orgUrl);
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByLabel("Discovered website")).toHaveCount(0);
    await connectDialog.getByRole("button", { name: "Discover websites" }).click();
    await connectDialog.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByText("Step 3 of 4")).toBeVisible();
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByRole("alert")).toContainText("Prepare the working directory");
    await connectDialog.getByLabel("Absolute working-directory path").fill("C:\\work\\fixture");
    await connectDialog.getByRole("button", { name: "Prepare working directory" }).click();
    await expect(connectDialog.getByText(/Fixture workspace/)).toBeVisible();
    await connectDialog.getByRole("button", { name: "Continue" }).click();
    await expect(connectDialog.getByText("Step 4 of 4")).toBeVisible();
    await expect(connectDialog.getByText(/does not deploy changes/)).toBeVisible();
    await connectDialog.getByLabel("Target label").fill(target.name);
    await expect(connectDialog.getByRole("button", { name: "Connect & analyze" })).toBeDisabled();
    await connectDialog.getByLabel("Environment", { exact: true }).selectOption("uat");
    await connectDialog.getByRole("button", { name: "Connect & analyze" }).click();
    await expect(connectDialog).not.toBeVisible();
    assert.deepEqual(requests.filter(r => r.path === "/api/targets").at(-1)?.body, {
      name: target.name, orgUrl: target.orgUrl, siteUrl: target.siteUrl, siteId: target.siteId, environment: "uat",
      dataModel: "standard", sourceMode: "local", sourcePath: "C:\\work\\fixture", credential: "azure-cli", monitorMinutes: 0,
    });
    await page.getByRole("button", { name: "Workspace workflow" }).click();
    await page.getByRole("button", { name: "Choose different source" }).click();
    for (const kind of ["git", "site"] as const) {
      await page.getByRole("button", { name: kind === "git" ? "Clone a Git repository" : "Download from Power Pages" }).click();
      await connectDialog.getByLabel("Dataverse organization URL").fill(target.orgUrl);
      await connectDialog.getByRole("button", { name: "Continue" }).click();
      if (kind === "git") {
        await connectDialog.getByRole("button", { name: "Discover websites" }).click();
        await connectDialog.getByLabel("Discovered website").selectOption(`${target.siteId}:standard`);
      } else {
        await connectDialog.getByText("Enter website details manually").click();
        await connectDialog.getByLabel("Website ID").fill(target.siteId);
        await connectDialog.getByLabel("Power Pages site URL").fill(target.siteUrl);
        await connectDialog.getByRole("button", { name: "Continue" }).click();
        await expect(connectDialog.getByRole("alert")).toContainText("data model");
        await connectDialog.getByLabel("Data model").selectOption("standard");
      }
      await connectDialog.getByRole("button", { name: "Continue" }).click();
      await connectDialog.getByLabel("Absolute working-directory path").fill("C:\\work\\fixture");
      if (kind === "git") await connectDialog.getByLabel("Git remote URL").fill("https://example.com/team/site.git");
      else {
        await connectDialog.getByRole("button", { name: "Sign in to Power Platform CLI" }).click();
        await expect(connectDialog.getByText("Fixture PAC sign-in completed.")).toBeVisible();
      }
      await connectDialog.getByRole("button", { name: "Prepare working directory" }).click();
      await expect(connectDialog.getByText(/Fixture workspace/)).toBeVisible();
      const prepared = requests.filter(r => r.path === "/api/workspaces").at(-1)?.body;
      assert.deepEqual(prepared, kind === "git"
        ? { kind, directory: "C:\\work\\fixture", remote: "https://example.com/team/site.git" }
        : { kind, directory: "C:\\work\\fixture", orgUrl: target.orgUrl, siteId: target.siteId, dataModel: "standard", siteType: "traditional" });
      await connectDialog.getByRole("button", { name: "Back" }).click();
      if (kind === "site") {
        await expect(connectDialog.getByLabel("Website ID")).toHaveValue(target.siteId);
        await connectDialog.getByRole("button", { name: "Discover websites" }).click();
        await connectDialog.getByLabel("Discovered website").selectOption(`${administrativeSiteId}:enhanced`);
      } else await expect(connectDialog.getByLabel("Discovered website")).toHaveValue(`${target.siteId}:standard`);
      await connectDialog.getByRole("button", { name: "Continue" }).click();
      if (kind === "site") {
        await connectDialog.getByLabel("Power Pages site URL").fill(target.siteUrl);
        await connectDialog.getByRole("button", { name: "Continue" }).click();
      }
      await expect(connectDialog.getByText(/Fixture workspace/)).toHaveCount(kind === "git" ? 1 : 0);
      await connectDialog.getByRole("button", { name: "Cancel" }).click();
    }
    await advancedSwitch.click();
    await page.getByRole("button", { name: "Launch guided mode" }).click();
    await expect(guidedSwitch).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Open the optional decision guide" }).click();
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
    await rm(sourceDirectory, { recursive: true, force: true });
  }
});

// The scope flow runs against the real cockpit server (injected discovery, temporary data directory); only the
// instrumented UI assets are substituted in the browser so coverage maps back to the sources.
test("scope reconciliation import, discovery, decisions and sign-off in a real browser", { timeout: 180_000 }, async () => {
  const ui = await buildCoverageUi(false);
  const org = "https://scope.crm.dynamics.com";
  const siteA = "a0000000-0000-4000-8000-00000000000a";
  const siteB = "b0000000-0000-4000-8000-00000000000b";
  const siteC = "c0000000-0000-4000-8000-00000000000c";
  const siteAUrl = "https://site-a0.powerappsportals.com";
  const siteCUrl = "https://site-c0.powerappsportals.com";
  const discovered = (status: "complete" | "incomplete"): DiscoveryResult => ({
    sites: [{ id: siteA, name: "Site A", dataModel: "standard", siteUrl: siteAUrl },
      { id: siteC, name: "Site C", dataModel: "standard", siteUrl: siteCUrl },
      ...(status === "complete" ? [{ id: siteB, name: "Site B", dataModel: "enhanced" as const }] : [])],
    modelsQueried: status === "complete"
      ? [{ dataModel: "standard", status: "read", recordsRead: 2, paginationComplete: true },
        { dataModel: "enhanced", status: "read", recordsRead: 1, paginationComplete: true }]
      : [{ dataModel: "standard", status: "read", recordsRead: 2, paginationComplete: true },
        { dataModel: "enhanced", status: "metadata-unavailable", recordsRead: 0, paginationComplete: false }],
    reasons: status === "complete" ? [] : ["The enhanced website model (mspp_website) was not readable in this synthetic run."],
    status,
  });
  let nextDiscovery = discovered("incomplete");
  const directory = await mkdtemp(resolve(".portalscope-scope-ui-"));
  const cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [],
    discover: async () => nextDiscovery });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const registered: Target = { ...targetInputSchema.parse({ name: "Registered site A", orgUrl: org, environment: "uat", siteId: siteA,
      siteUrl: siteAUrl, dataModel: "standard", sourceMode: "local", sourcePath: directory }),
    id: randomUUID(), createdAt: new Date().toISOString() };
    await cockpit.store.saveTarget(registered);
    const collected = inventory();
    Object.assign(collected, { orgUrl: org, siteUrl: siteAUrl, siteId: siteA, dataModel: "standard" });
    await cockpit.store.saveMission({ id: randomUUID(), target: registered, mode: "live", status: "READY", phase: "collect",
      createdAt: registered.createdAt, updatedAt: registered.createdAt, events: [], resolutions: [], applied: [],
      warnings: [], gitCommit: null, inventory: collected });
    // Site C is registered but never collected, so it is listed as unassessed with a reason.
    await cockpit.store.saveTarget({ ...targetInputSchema.parse({ name: "Registered site C", orgUrl: org, environment: "uat", siteId: siteC,
      siteUrl: siteCUrl, dataModel: "standard", sourceMode: "local", sourcePath: directory }),
    id: randomUUID(), createdAt: registered.createdAt });

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: "light" });
    const errors: string[] = [];
    page.on("pageerror", e => errors.push(e.message));
    const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".map": "application/json" };
    await page.route(url => url.origin === cockpit.origin && !url.pathname.startsWith("/api/"), async route => {
      const path = new URL(route.request().url()).pathname === "/" ? "/index.html" : new URL(route.request().url()).pathname;
      const content = ui.assets.get(path);
      if (content === undefined) return route.fulfill({ status: 404, body: "" });
      return route.fulfill({ status: 200, contentType: types[extname(path)] ?? "application/octet-stream", body: Buffer.from(content) });
    });
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    await page.goto(`${cockpit.origin}/#${new URLSearchParams({ key: cockpit.accessKey })}`);
    await page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Scope reconciliation" }).click();
    await expect(page.getByRole("heading", { name: "Scope reconciliation" })).toBeVisible();

    const importPanel = page.locator("section.panel", { has: page.getByRole("heading", { name: "Import administrator site list" }) }).last();
    const discoveryPanel = page.locator("section.panel", { has: page.getByRole("heading", { name: "Fresh read-only discovery" }) });
    const reviewPanel = page.locator("section.panel", { has: page.getByRole("heading", { name: "Site scope review and sign-off" }) });
    const importButton = importPanel.getByRole("button", { name: "Import administrator site list" });
    const fileInput = importPanel.getByLabel("Administrator site export file");
    const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
    await expect(reviewPanel).toHaveCount(0);
    await expect(discoveryPanel).toHaveCount(0);

    // Oversized files are refused before they are read.
    await fileInput.setInputFiles({ name: "huge.csv", mimeType: "text/csv", buffer: Buffer.alloc(5 * 1024 * 1024 + 1, "a") });
    await expect(importPanel.getByRole("alert")).toContainText("huge.csv is 5.0 MB; the limit is 5 MB. Nothing was read.");
    await expect(importPanel.getByRole("table", { name: "Imported site preview" })).toHaveCount(0);

    // Several competing id columns: no automatic choice, import blocked until one is chosen.
    await fileInput.setInputFiles(csv("competing.csv",
      `Id,Website Id,Name,Model\n${siteA},${siteB},Site A,standard\n`));
    await expect(importPanel.getByRole("alert")).toContainText("several columns that could hold the site ID");
    await expect(importButton).toBeDisabled();
    const idColumn = importPanel.getByLabel("Site id column");
    await expect(idColumn).toBeVisible();
    await idColumn.selectOption("Website Id");
    await expect(importPanel.getByRole("table", { name: "Imported site preview" })).toContainText(siteB);
    await expect(importPanel.getByRole("alert")).toHaveCount(0);
    await expect(importPanel).toContainText("other possible id columns");
    await expect(importPanel.getByText("Loaded competing.csv")).toBeVisible();
    await importPanel.getByLabel("Administrator site export text").fill("");
    await expect(idColumn).toHaveCount(0);

    // A row without a data model is rejected, never guessed.
    const badCsv = `Id,Name,Model,Url\n${siteA},Site A,standard,site-a0.powerappsportals.com\n${siteB},Site B,,\n`;
    await fileInput.setInputFiles(csv("sites.csv", badCsv));
    await expect(importPanel.getByRole("alert")).toContainText("Row 2: dataModel is missing; it is never guessed.");
    await expect(importPanel.getByRole("alert")).toContainText("1 error");
    await expect(importButton).toBeDisabled();
    await importPanel.getByLabel("Dataverse organization URL").fill(org);
    await importPanel.getByLabel("Administrative source").selectOption("pac");
    await importPanel.getByLabel("Private evidence reference").fill("Synthetic fixture; no tenant evidence");
    await expect(importButton).toBeDisabled();

    // The corrected file also lists site A twice so the duplicate identity is reported.
    await fileInput.setInputFiles(csv("sites.csv",
      `Id,Name,Model,Url\n${siteA},Site A,standard,site-a0.powerappsportals.com\n${siteB},Site B,enhanced,\n${siteA},Site A again,standard,\n${siteC},Site C,standard,site-c0.powerappsportals.com\n`));
    const preview = importPanel.getByRole("table", { name: "Imported site preview" });
    await expect(preview).toContainText("Site B");
    await expect(preview.getByRole("row")).toHaveCount(5);
    await expect(importPanel.getByRole("alert")).toHaveCount(0);
    await expect(importPanel).toContainText("describe the same standard site");
    await expect(importPanel).toContainText("4 sites");
    await expect(importButton).toBeEnabled();
    await importButton.click();
    await expect(page.getByLabel("Saved administrative list")).toBeVisible();
    await expect(page.getByText("Assessment: incomplete; wildcard status: unknown. Authoritative: no.")).toBeVisible();
    await expect(page.getByLabel("Scope sign-off state")).toContainText("NONE");
    await expect(importButton).toBeDisabled();

    // The three-way review: B is missing from registration, A is listed twice.
    const differences = reviewPanel.getByRole("table", { name: "Per-site differences" });
    const rowsFor = (id: string, difference: string) => ({
      decision: reviewPanel.getByLabel(`Decision for ${id} ${difference}`),
      reason: reviewPanel.getByLabel(`Reason for ${id} ${difference}`),
      by: reviewPanel.getByLabel(`Decided by for ${id} ${difference}`),
      duplicateOf: reviewPanel.getByLabel(`Duplicate of for ${id} ${difference}`),
      row: differences.locator("tr", { has: page.getByLabel(`Decision for ${id} ${difference}`) }),
    });
    const missingB = rowsFor(siteB, "missing-from-registration");
    const duplicateA = rowsFor(siteA, "duplicate-identity");
    await expect(missingB.row).toContainText("UNRESOLVED");
    await expect(duplicateA.row).toBeVisible();
    await expect(reviewPanel).toContainText("2 differences reviewed: 2 unresolved, 0 resolved");
    await expect(reviewPanel.getByLabel("Decision for " + siteB + " missing-from-registration").locator("option")).toHaveText(["register-and-collect", "inaccessible", "excluded"]);

    // The unresolved differences keep sign-off disabled, with the reasons listed.
    const notReady = reviewPanel.getByRole("region", { name: "Not ready for sign-off" });
    const unassessed = reviewPanel.getByRole("region", { name: "Unassessed sites" });
    await expect(notReady).toBeVisible();
    await expect(reviewPanel.getByText("Sign-off is disabled until the items")).toBeVisible();
    await expect(reviewPanel.getByLabel("Approver name")).toBeDisabled();
    await expect(reviewPanel.getByRole("button", { name: "Record scope sign-off" })).toBeDisabled();
    await expect(unassessed).toContainText(`standard/${siteC}: The registered target has no finished collection yet.`);
    const decide = async (site: ReturnType<typeof rowsFor>, kind: string, reason: string) => {
      await site.decision.selectOption(kind);
      await site.reason.fill(reason);
      await site.by.fill("Synthetic Reviewer");
      await site.row.getByRole("button", { name: "Record decision" }).click();
    };
    const recordB = missingB.row.getByRole("button", { name: "Record decision" });
    const recordA = duplicateA.row.getByRole("button", { name: "Record decision" });
    const decideDuplicate = async () => {
      await expect(duplicateA.duplicateOf).toBeVisible();
      await duplicateA.reason.fill("Listed twice in the export.");
      await duplicateA.by.fill("Synthetic Reviewer");
      await expect(recordA).toBeDisabled();
      await expect(duplicateA.duplicateOf.locator("option")).toContainText(["Select a site", `enhanced/${siteB}`]);
      await duplicateA.duplicateOf.selectOption({ label: `enhanced/${siteB}` });
      await expect(recordA).toBeEnabled();
      await recordA.click();
      await expect(duplicateA.row).toContainText(`duplicate of enhanced/${siteB}`);
    };

    // Decisions can be recorded without a snapshot; they are effective only for that (empty) binding.
    await decide(missingB, "inaccessible", "Owner confirmed B is not reachable.");
    await expect(missingB.row).not.toContainText("UNRESOLVED");
    await decideDuplicate();
    await expect(reviewPanel).toContainText("0 unresolved, 2 resolved");
    await expect(unassessed).toContainText(`enhanced/${siteB}`);

    // An incomplete snapshot: earlier decisions are informational only, so the differences are unresolved again.
    const snapshotSelect = discoveryPanel.getByLabel("Discovery snapshot", { exact: true });
    await discoveryPanel.getByLabel("Discovery credential strategy").selectOption("default");
    await discoveryPanel.getByLabel("Discovery tenant ID").fill("00000000-0000-4000-8000-000000000000");
    await discoveryPanel.getByRole("button", { name: "Run read-only discovery" }).click();
    const details = discoveryPanel.getByLabel("Selected discovery snapshot details");
    await expect(details).toContainText("INCOMPLETE");
    await expect(details).toContainText("mspp_website) was not readable in this synthetic run");
    await expect(details).toContainText("enhanced: metadata-unavailable, 0 records read, pagination incomplete");
    await expect(details).toContainText("An incomplete snapshot cannot support a \"no sites missing\" result.");
    await expect(reviewPanel).toContainText("INCOMPLETE (warning)");
    await expect(reviewPanel.getByText("Discovery: The enhanced website model")).toBeVisible();
    await expect(reviewPanel).toContainText("recorded against a different snapshot; informational only, not effective for this review.");
    await expect(reviewPanel).toContainText(/[1-9]\d* unresolved, 0 resolved/);
    await expect(missingB.row).toContainText("UNRESOLVED");
    await expect(reviewPanel.getByRole("button", { name: "Record scope sign-off" })).toBeDisabled();
    await expect(notReady).toBeVisible();

    // Unbind and rebind through the select: decisions follow the binding.
    await snapshotSelect.selectOption("");
    await expect(details).toHaveCount(0);
    await expect(reviewPanel).not.toContainText("INCOMPLETE (warning)");
    await expect(reviewPanel).not.toContainText("recorded against a different snapshot");
    await expect(reviewPanel).toContainText("0 unresolved, 2 resolved");
    await snapshotSelect.selectOption({ index: 1 });
    await expect(details).toContainText("INCOMPLETE");
    await expect(reviewPanel).toContainText("recorded against a different snapshot");

    // A complete snapshot (now the newest) needs its own decisions.
    nextDiscovery = discovered("complete");
    await discoveryPanel.getByRole("button", { name: "Run read-only discovery" }).click();
    await expect(details).toContainText("COMPLETE");
    await expect(details).toContainText("enhanced: read, 1 records read, pagination complete");
    await expect(details).not.toContainText("An incomplete snapshot");
    await expect(snapshotSelect.locator("option")).toHaveCount(3);
    await expect(reviewPanel).not.toContainText("INCOMPLETE (warning)");
    await expect(reviewPanel).toContainText("recorded against a different snapshot");
    await expect(reviewPanel).toContainText("2 unresolved, 0 resolved");
    await expect(notReady).toBeVisible();

    // Short reasons never reach the server.
    await missingB.decision.selectOption("register-and-collect");
    await missingB.reason.fill("too short");
    await missingB.by.fill("Synthetic Reviewer");
    await expect(missingB.row).toContainText("1 more character required (minimum 10).");
    await expect(recordB).toBeDisabled();
    await missingB.reason.fill("Register B soon.");
    await expect(missingB.row).toContainText("Reason length is sufficient.");
    await recordB.click();
    await expect(missingB.row).toContainText("UNRESOLVED (pending registration)");
    await expect(reviewPanel).toContainText("2 unresolved, 0 resolved");
    await expect(unassessed).not.toContainText(`enhanced/${siteB}`);
    await decide(missingB, "inaccessible", "Owner confirmed B is not reachable.");
    await expect(missingB.row).toContainText("inaccessible");
    await expect(missingB.row).toContainText("Owner confirmed B is not reachable.");
    await expect(missingB.row).not.toContainText("UNRESOLVED");
    await expect(unassessed).toContainText(`enhanced/${siteB}`);
    await decideDuplicate();
    await expect(reviewPanel).toContainText("0 unresolved, 2 resolved");
    await expect(reviewPanel.getByRole("region", { name: "Not ready for sign-off" })).toHaveCount(0);

    // The sign-off cites the newest assessment, which must come from the bound snapshot: compare first.
    const compare = async () => {
      const done = page.waitForResponse(response => response.url().endsWith("/api/environment-assessments") && response.request().method() === "POST");
      await page.getByRole("button", { name: "Compare saved list" }).click();
      await done;
    };
    await compare();
    const signOff = reviewPanel.getByRole("region", { name: "Scope sign-off" });
    const recordSignOff = signOff.getByRole("button", { name: "Record scope sign-off" });
    const statement = signOff.getByRole("checkbox", { name: SIGN_OFF_STATEMENT });
    await expect(signOff).toContainText("self-declared and not authenticated");
    await expect(signOff.getByLabel("Approver name")).toBeEnabled();
    await signOff.getByLabel("Approver name").fill("Synthetic Approver");
    await signOff.getByLabel("Approver role").fill("Synthetic Role");
    await expect(recordSignOff).toBeDisabled();
    await statement.check();
    await expect(recordSignOff).toBeEnabled();
    await recordSignOff.click();
    await expect(signOff.getByRole("status")).toContainText("Signed off by Synthetic Approver (Synthetic Role)");
    await expect(signOff.getByRole("table", { name: "Scope sign-off history" }).getByRole("row")).toHaveCount(2);
    await expect(signOff.getByLabel("Approver name")).toHaveCount(0);

    // The comparison block reflects the signed state without claiming authority.
    await page.getByRole("button", { name: "Compare saved list" }).click();
    const signState = page.getByLabel("Scope sign-off state");
    await expect(signState).toContainText("SIGNED / OPERATOR-ATTESTED");
    await expect(signState).toContainText("Synthetic Approver (Synthetic Role)");
    await expect(signState).toContainText("self-declared, not authenticated");
    await expect(page.getByText("Authoritative: no.")).toBeVisible();
    await page.getByText(/Administrative sites missing from registered targets \(\d+\)/).click();

    // A further decision changes the digest: the sign-off turns stale and a re-sign is required.
    await missingB.decision.selectOption("excluded");
    await missingB.reason.fill("B is excluded from this rollout.");
    await recordB.click();
    await expect(signOff.getByRole("alert")).toContainText("a re-sign is required");
    await expect(signOff.getByRole("status")).toHaveCount(0);
    await expect(signOff.getByLabel("Approver name")).toBeEnabled();
    await compare();
    await expect(signState).toContainText("STALE");
    await expect(signState).toContainText("no longer applies");
    await signOff.getByLabel("Approver name").fill("Second Approver");
    await signOff.getByLabel("Approver role").fill("Synthetic Role");
    await statement.check();
    await recordSignOff.click();
    await expect(signOff.getByRole("status")).toContainText("Signed off by Second Approver");
    await expect(signOff.getByRole("table", { name: "Scope sign-off history" }).getByRole("row")).toHaveCount(3);

    // A newer snapshot makes the bound one outdated: stale, blocked, and not signable until the newest is reviewed.
    await discoveryPanel.getByRole("button", { name: "Run read-only discovery" }).click();
    await expect(snapshotSelect.locator("option")).toHaveCount(4);
    await expect(reviewPanel).toContainText("recorded against a different snapshot");
    await expect(notReady).toBeVisible();
    await snapshotSelect.selectOption({ index: 2 });
    await expect(notReady).toContainText("A newer discovery snapshot exists for this organization and environment");
    await expect(signOff.getByRole("alert")).toContainText("a re-sign is required");
    await expect(signOff.getByLabel("Approver name")).toBeDisabled();
    await expect(recordSignOff).toBeDisabled();
    await snapshotSelect.selectOption({ index: 1 });
    await expect(notReady).not.toContainText("A newer discovery snapshot exists");
    await expect(notReady).toContainText("no recorded disposition");
    await expect(signOff.getByLabel("Approver name")).toBeDisabled();
    await decide(missingB, "inaccessible", "Owner confirmed B is not reachable.");
    await expect(missingB.row).not.toContainText("UNRESOLVED");
    await decideDuplicate();
    await expect(notReady).toHaveCount(0);
    await compare();
    await signOff.getByLabel("Approver name").fill("Third Approver");
    await signOff.getByLabel("Approver role").fill("Synthetic Role");
    await statement.check();
    await recordSignOff.click();
    await expect(signOff.getByRole("status")).toContainText("Signed off by Third Approver");

    // "authoritative" only ever appears negated.
    const text = await page.locator(".workspace").innerText();
    for (const match of text.matchAll(/authoritative/gi)) {
      const context = text.slice(Math.max(0, match.index - 120), match.index + 20);
      assert.match(context, /never|not |: no\b/i, `"authoritative" used without negation: ${context}`);
    }

    // Leaving and returning reloads the saved list, review and snapshots from the server.
    const secondList: AdministrativeInventoryRecord = { id: randomUUID(), receivedAt: new Date().toISOString(), independentVerification: "UNVERIFIED",
      manifest: { contractVersion: 1, orgUrl: org, environment: "uat", source: "pac", capturedAt: new Date(Date.now() - 86_400_000).toISOString(),
        evidenceReference: "Synthetic second list", sites: [{ id: siteA, name: "Site A", dataModel: "standard" }] } };
    await cockpit.store.saveAdministrativeInventory(secondList);
    await page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Command center" }).click();
    await page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Scope reconciliation" }).click();
    const savedList = page.getByLabel("Saved administrative list");
    await expect(savedList.locator("option")).toHaveCount(2);
    await expect(reviewPanel.getByLabel(`Decision for ${siteB} missing-from-registration`)).toBeVisible();

    // Changing the list or snapshot clears the review at once, so a stale digest can never be submitted.
    await page.route(url => url.pathname === "/api/scope-review", async route => {
      await new Promise(done => setTimeout(done, 1500));
      await route.continue();
    });
    await savedList.selectOption({ index: 1 });
    await expect(reviewPanel).toContainText("No site scope review is loaded");
    await expect(signOff.getByRole("button", { name: "Record scope sign-off" })).toHaveCount(0);
    await expect(reviewPanel.getByLabel(`Decision for ${siteA} duplicate-identity`)).toHaveCount(0);
    await savedList.selectOption({ index: 0 });
    await expect(reviewPanel).toContainText("No site scope review is loaded");
    await expect(reviewPanel.getByLabel(`Decision for ${siteB} missing-from-registration`)).toBeVisible();
    await snapshotSelect.selectOption({ index: 1 });
    await expect(reviewPanel).toContainText("No site scope review is loaded");
    await expect(reviewPanel.getByLabel(`Decision for ${siteB} missing-from-registration`)).toBeVisible();
    await page.unroute(url => url.pathname === "/api/scope-review");
    assert.deepEqual(errors, []);

    const scopeFiles = ["ScopePanel.tsx", "ScopeImport.tsx", "ScopeDiscovery.tsx", "ScopeReview.tsx"];
    assertUiCoverage(ui, await page.coverage.stopJSCoverage(), scopeFiles, "scope UI");
  } finally {
    await browser?.close();
    await cockpit.close();
    await rm(directory, { recursive: true, force: true });
  }
});
