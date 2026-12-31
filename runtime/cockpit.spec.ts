import { test, expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { build } from "vite";
import { runningCockpit, startCockpit } from "../cockpit/server.ts";
import { calculateBuildId } from "../cockpit/vite.config.ts";
import { missionSchema, summarize } from "../cockpit/types.ts";
import type { Mission } from "../cockpit/types.ts";
import { Store } from "../cockpit/store.ts";

let cockpit: Awaited<ReturnType<typeof startCockpit>>;
let directory = "";
test.beforeAll(async () => {
  directory = await mkdtemp(resolve(".cyan-cockpit-ui-"));
  cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
});
test.afterAll(async () => {
  await cockpit?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
const headers = () => ({ Authorization: `Bearer ${cockpit.accessKey}` });

test("corrupt history remains visibly incomplete without hiding valid registered runs", async ({ page }) => {
  const root = await mkdtemp(resolve(".history-ui-"));
  let isolated: Awaited<ReturnType<typeof startCockpit>> | undefined;
  try {
    // Build only into this test's private root; never replace a running cockpit's assets.
    await build({ configFile: resolve("cockpit", "vite.config.ts"), logLevel: "silent",
      build: { outDir: join(root, "dist", "ui"), emptyOutDir: true } });
    await copyFile(resolve("DISCLAIMER.md"), join(root, "DISCLAIMER.md"));
    const dataDirectory = join(root, "data");
    const store = new Store(dataDirectory);
    await store.initialize();
    const target = {
      id: randomUUID(), name: "Resilient registered target", environment: "uat" as const,
      orgUrl: "https://fixture.crm.dynamics.com", siteUrl: "https://fixture.powerappsportals.com",
      siteId: randomUUID(), dataModel: "standard" as const, sourceMode: "local" as const,
      sourcePath: root, credential: "azure-cli" as const, monitorMinutes: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
    };
    await store.saveTarget(target);
    await store.saveMission({
      id: randomUUID(), target, mode: "live", status: "READY", phase: "plan",
      createdAt: target.createdAt, updatedAt: target.createdAt,
      events: [], resolutions: [], applied: [], warnings: [], gitCommit: null,
    });
    const damagedId = randomUUID();
    await writeFile(join(dataDirectory, "missions", `${damagedId}.json`), "{broken");
    isolated = await startCockpit({ root, port: 0, dataDirectory, toolCapabilities: [] });
    await page.goto(`${isolated.origin}/#key=${isolated.accessKey}`);
    const warning = page.getByRole("alert").filter({ hasText: "Mission history is incomplete" });
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(`${damagedId}.json`);
    const register = page.locator("section").filter({ has: page.getByRole("heading", { name: "Registered-target environment register" }) });
    await expect(register).toContainText("HISTORY INCOMPLETE");
    await expect(register).toContainText("Resilient registered target");
    await expect(register).toContainText("Available record: READY");
    await page.route("**/api/missions/*", route => route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({ error: "Selected historical mission is unavailable." }),
    }));
    await register.getByRole("button", { name: "Inspect latest evidence" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Operation needs attention" })).toContainText("Selected historical mission is unavailable.");
    await expect(warning).toBeVisible();
    await page.getByRole("button", { name: "Mission history", exact: true }).first().click();
    await expect(warning).toBeVisible();
    await page.reload();
    await expect(warning).toBeVisible();
  } finally {
    await isolated?.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function synthetic(blockedExample = false): Promise<Mission> {
  const response = await fetch(`${cockpit.origin}/api/missions`, {
    method: "POST", headers: { ...headers(), "Content-Type": "application/json" }, body: JSON.stringify({ synthetic: true, blockedExample }),
  });
  expect(response.status).toBe(202);
  const created = missionSchema.parse(await response.json());
  return cockpit.engine.wait(created.id);
}

test("the browser cockpit approves and verifies a real synthetic engine run", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error" && message.text().includes("Content Security Policy")) errors.push(message.text()); });
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  await expect(page).toHaveTitle("PortalScope — Power Pages Column Inspector");
  await expect(page.getByText("PortalScope", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your operation, under control." })).toBeVisible();
  await expect(page).not.toHaveURL(/#key=/);
  await page.getByRole("button", { name: "Try synthetic mission", exact: true }).click();
  await expect(page.getByText("SYNTHETIC TRAINING / NOT LIVE EVIDENCE")).toBeVisible();
  const approve = page.getByRole("button", { name: "Review simulated batch", exact: true });
  await expect(approve).toBeEnabled({ timeout: 20000 });
  await approve.click();
  const dialog = page.getByRole("dialog", { name: "Approve synthetic simulation" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Webapi/fixture_order/fields", { exact: true })).toBeVisible();
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Approve simulation", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Download evidence", exact: true })).toBeEnabled({ timeout: 20000 });
  await expect(page.getByText("Verification scope: synthetic", { exact: true })).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download evidence", exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/mission-.*-synthetic\.json/);
  await page.getByRole("button", { name: "Verification", exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Synthetic verification only" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("connect dialog keeps submission disabled until required fields and a source folder are selected", async ({ page }) => {
  const sourceDirectory = await mkdtemp(resolve(".connect-source-ui-"));
  try {
    await writeFile(join(sourceDirectory, "site.js"), "fetch('/_api/contacts?$select=firstname');");
    await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
    await page.getByRole("button", { name: "Connect website", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Connect and analyze a website" });
    const submit = dialog.getByRole("button", { name: "Connect & analyze", exact: true });
    await expect(submit).toBeDisabled();
    await dialog.getByLabel("Target label").fill("Browser fixture");
    await dialog.getByLabel("Dataverse organization URL").fill("https://fixture.crm.dynamics.com");
    await dialog.getByLabel("Website ID").fill("20000000-0000-4000-8000-000000000001");
    await dialog.getByLabel("Power Pages site URL").fill("https://fixture.powerappsportals.com");
    await dialog.getByLabel("How will you obtain the source?").selectOption("upload");
    await expect(submit).toBeDisabled();
    await dialog.locator('input[webkitdirectory]').setInputFiles(sourceDirectory);
    await expect(submit).toBeEnabled();
  } finally {
    await rm(sourceDirectory, { recursive: true, force: true });
  }
});

test("the unlock screen follows the system theme and keeps manual changes when unlocking", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(cockpit.origin);
  await expect(page.getByRole("heading", { name: "Unlock your local cockpit" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const brandFill = () => page.locator("html").evaluate(element => getComputedStyle(element).getPropertyValue("--brand-fill").trim());
  expect(await brandFill()).toBe("#babaff");
  const theme = page.getByRole("button", { name: "Toggle color theme" });
  await page.keyboard.press("Tab");
  await expect(theme).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(theme).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await brandFill()).toBe("#5b2ab5");
  await page.getByText("Enter a private key manually", { exact: true }).click();
  await page.getByLabel("Local access key").fill(cockpit.accessKey);
  await page.getByRole("button", { name: "Unlock cockpit" }).click();
  await expect(page.getByRole("heading", { name: "Your operation, under control." })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("disclaimers stay visible without covering controls and a locked tab recovers through the local launch URL", async ({ page }) => {
  await page.goto(cockpit.origin);
  const notice = page.locator(".app-frame > .site-disclaimer");
  await expect(notice).toContainText("AS IS. No warranties. Use at your own risk.");
  const build = notice.locator(".build-id");
  await expect(build).toHaveText(/^Build [a-f0-9]{12}$/);
  const buildText = await build.innerText();
  expect(buildText).toBe(`Build ${calculateBuildId(resolve("."))}`);
  await expect(notice).toBeInViewport({ ratio: 1 });
  const recovery = page.locator(".unlock-recovery");
  await expect(recovery.getByRole("listitem")).toHaveCount(4);
  await expect(recovery).toContainText("File Explorer");
  await expect(recovery).toContainText("Start PortalScope.cmd");
  await expect(recovery).toContainText("new browser tab");
  await expect(recovery).toContainText("browser's address bar");
  await expect(page.getByText("npm run kit -- open", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Local access key")).not.toBeVisible();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(recovery.getByRole("listitem")).toHaveCount(4);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByText("Enter a private key manually", { exact: true }).click();
  await expect(page.getByText("Enter only the key here.", { exact: false })).toBeVisible();
  const running = await runningCockpit(directory);
  if (!running) throw new Error("The local recovery record is missing.");
  await page.goto(running.launchUrl);
  await expect(page.getByRole("heading", { name: "Your operation, under control." })).toBeVisible();
  await page.getByRole("button", { name: "Lock cockpit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Unlock your local cockpit" })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem("power-pages-cockpit-key"))).toBeNull();
  await page.goto(running.launchUrl);
  await expect(page.getByRole("heading", { name: "Your operation, under control." })).toBeVisible();
  await expect(page).not.toHaveURL(/#key=/);
  expect(await page.evaluate(() => localStorage.getItem("power-pages-cockpit-key"))).toBeNull();
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    const navigation = page.getByRole("navigation", { name: "Operations" });
    for (const name of ["Command center", "Change plans", "Call sites & exceptions", "Verification", "Mission history", "Connections & sessions"]) {
      await navigation.getByRole("button", { name, exact: true }).click();
      await expect(notice).toBeInViewport({ ratio: 1 });
      await expect(build).toHaveText(buildText);
    }
    const scroll = page.locator(width > 780 ? ".shell > main" : ".shell");
    await scroll.evaluate(element => { element.scrollTop = element.scrollHeight; });
    await expect(notice).toBeInViewport({ ratio: 1 });
    const contentBox = await page.locator(".shell").boundingBox();
    const noticeBox = await notice.boundingBox();
    if (!contentBox || !noticeBox) throw new Error("The tool frame or disclaimer is missing.");
    expect(contentBox.y + contentBox.height).toBeLessThanOrEqual(noticeBox.y + 1);
    expect(noticeBox.height).toBeLessThanOrEqual(80);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  }
  await page.getByRole("button", { name: "Connect website", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect and analyze a website" });
  const modalNotice = dialog.locator(".site-disclaimer");
  await expect(modalNotice).toBeInViewport({ ratio: 1 });
  await expect(modalNotice.locator(".build-id")).toHaveText(buildText);
  const bodyBox = await dialog.locator(".dialog-body").boundingBox();
  const modalNoticeBox = await modalNotice.boundingBox();
  if (!bodyBox || !modalNoticeBox) throw new Error("The dialog or disclaimer is missing.");
  expect(bodyBox.y + bodyBox.height).toBeLessThanOrEqual(modalNoticeBox.y + 1);
  const popup = page.waitForEvent("popup");
  await modalNotice.getByRole("link", { name: "Full disclaimer" }).click();
  const fullNotice = await popup;
  await expect(fullNotice.locator("body")).toContainText("Limitation of liability");
  await fullNotice.close();
  await expect(dialog).toBeVisible();
});

test("an unresolved synthetic caller is reviewed against visible source before the plan unblocks", async ({ page }) => {
  const blocked = await synthetic(true);
  expect(blocked.status).toBe("BLOCKED");
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  await page.getByRole("button", { name: "Mission history", exact: true }).click();
  const row = page.getByRole("row").filter({ hasText: blocked.id.slice(0, 8) });
  await row.getByRole("button", { name: "Open", exact: false }).click();
  await expect(page.getByRole("button", { name: "Review exceptions", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Review exceptions", exact: true }).click();
  const callRow = page.getByRole("row").filter({ hasText: "UNRESOLVED" }).last();
  await callRow.getByRole("button", { name: "Inspect / review", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Inspect and resolve a source-bound caller" });
  await expect(dialog.locator("pre")).toContainText('fetch("/_api/" + runtimeTable)');
  await dialog.getByRole("combobox", { name: "Entity set", exact: true }).selectOption("fixture_orders");
  await dialog.getByLabel("Actual API URL", { exact: true }).fill("/_api/fixture_orders?$select=fixture_name");
  await dialog.getByLabel("Actual columns by table logical name (JSON)", { exact: false }).fill('{"fixture_order":["fixture_name"]}');
  await dialog.getByLabel("Review evidence / explanation", { exact: true }).fill("Confirmed the actual runtime request using the synthetic source fixture.");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Save review & re-evaluate", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole("button", { name: "Review simulated batch", exact: true })).toBeEnabled();
});

test("live plans expose declaration and reconciliation, not live approval", async ({ page }) => {
  const planned = await synthetic();
  const live: Mission = { ...planned, mode: "live" };
  await cockpit.store.saveMission(live);
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  await page.getByRole("button", { name: "Mission history", exact: true }).click();
  await page.getByRole("row").filter({ hasText: live.id.slice(0, 8) }).getByRole("button", { name: "Open", exact: false }).click();
  await page.getByRole("button", { name: "View manual batch", exact: true }).click();
  await expect(page.getByText("This declaration is not approval or proof of application.", { exact: false })).toBeVisible();
  const handoff = page.locator(".panel").filter({ has: page.getByRole("heading", { name: "Manual handoff & recovery", exact: true }) });
  await expect(handoff).toContainText("Direct live settings writes remain disabled");
  await expect(handoff).toContainText("Manual delivery is not atomic");
  await expect(handoff).toContainText("Do not declare the whole batch applied, retry automatically, or restore wildcard values");
  await expect(handoff).toContainText("Only that an operator made a statement");
  await expect(page.getByRole("button", { name: "Review batch", exact: true })).toHaveCount(0);
  const request = page.waitForRequest(request => request.url().endsWith("/external-verify") && request.method() === "POST");
  await page.route("**/external-verify", route => route.fulfill({ status: 202, json: live }));
  await page.getByLabel("External application description").fill("Applied through an approved synthetic test process.");
  await page.getByRole("checkbox", { name: /I declare this exact plan/ }).check();
  await page.getByRole("button", { name: "Record declaration & verify" }).click();
  const payload = (await request).postDataJSON() as { planHash: string; confirmed: boolean };
  expect(payload.planHash).toBe(live.plan?.hash);
  expect(payload.confirmed).toBe(true);
});

test("desktop and mobile views fit without horizontal document overflow", async ({ page }) => {
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  await page.getByRole("button", { name: "Connect website", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Connect and analyze a website" });
  await expect(dialog.getByRole("button", { name: "Connect & analyze", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole("heading", { name: "Your operation, under control." })).toBeVisible();
  const navigation = page.getByRole("navigation", { name: "Operations" });
  await navigation.getByRole("button", { name: "Mission history" }).click();
  await expect(navigation.getByRole("button", { name: "Mission history" })).toHaveAttribute("aria-current", "page");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.getByRole("button", { name: "Lock cockpit", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Unlock your local cockpit", exact: true })).toBeVisible();
});

test("legacy live CONFIG_VERIFIED never collapses missing release, column controls and runtime into approval", async ({ page }) => {
  const planned = await synthetic();
  const live: Mission = { ...planned, mode: "live", status: "CONFIG_VERIFIED",
    verification: { checkedAt: new Date().toISOString(), scope: "read-only", readBackPassed: true,
      securityUnchanged: true, gates: [], complete: true, runtime: [
        { name: "Mock GET", profile: "declared role", status: "PASS", message: "Local fixture only" },
        { name: "Mock deny", profile: "declared role", status: "SKIPPED", message: "No isolated data" },
      ] } };
  await cockpit.store.saveMission(live);
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  await page.getByRole("button", { name: "Mission history", exact: true }).click();
  await page.getByRole("row").filter({ hasText: live.id.slice(0, 8) }).getByRole("button", { name: "Open", exact: false }).click();
  const dimensions = page.locator(".panel").filter({ has: page.getByRole("heading", { name: "Verification dimensions", exact: true }) });
  await expect(dimensions).toContainText("CONFIG_VERIFIED means scoped configuration checks only");
  await expect(dimensions).toContainText("MATCH / SCOPED");
  await expect(dimensions).toContainText("no release-bound provenance");
  await expect(dimensions).toContainText("UNKNOWN / legacy snapshot absent");
  await expect(dimensions).toContainText("1/4 recorded checks passed; 0 failed; 3 skipped/unverified");
  await expect(dimensions).toContainText("Production remains NO-GO");
  await expect(dimensions.getByText("UNVERIFIED", { exact: true })).toHaveCount(3);
  const linked: Mission = { ...live, inventory: { ...live.inventory!, columnSecurity: { contractVersion: 1,
    authorizationModel: "power-pages", status: "PASS", collectedAt: new Date().toISOString(),
    evidenceReferences: ["fixture only"], controls: [], reasons: [] } },
    scan: { ...live.scan!, provenance: { contractVersion: 1, acquisition: "operator-local", status: "LINKED",
      sourceHash: live.scan!.sourceHash, orgUrl: live.target.orgUrl, siteId: live.target.siteId,
      releaseId: "mock-release", artifactHash: "a".repeat(64), buildId: "mock-build",
      evidenceReferences: ["fixture only"], recordedAt: new Date().toISOString() } } };
  await page.route(`**/api/missions/${live.id}`, route => route.fulfill({ json: linked }));
  await expect(dimensions).toContainText("LINKED / INTAKE ONLY", { timeout: 10000 });
  await expect(dimensions).toContainText("Column-control collection: PASS");
  await expect(dimensions).toContainText("independent coverage is UNVERIFIED");
  await expect(dimensions).toContainText("Production remains NO-GO");
});

test("registered-only denominators retain missing, failed and unsupported scope without discovery claims", async ({ page }) => {
  const planned = await synthetic();
  const first = { ...planned.target, id: "10000000-0000-4000-8000-000000000001", name: "Register failed fixture",
    orgUrl: "https://register-fixture.crm.dynamics.com", siteUrl: "https://register-fixture.powerappsportals.com",
    siteId: "20000000-0000-4000-8000-000000000001", sourcePath: resolve("fixtures") };
  const missing = { ...first, id: "10000000-0000-4000-8000-000000000002", name: "Register missing fixture" };
  await cockpit.store.saveTarget(first);
  await cockpit.store.saveTarget(missing);
  const live: Mission = { ...planned, mode: "live", status: "FAILED", target: first,
    inventory: { ...planned.inventory!, coverage: {
      ...planned.inventory!.coverage!,
      accessMetadata: { status: "incomplete", recordsRead: 2, paginationComplete: true },
    }, configurationIssues: [], columnSecurity: { contractVersion: 1, authorizationModel: "unknown",
      status: "UNSUPPORTED", collectedAt: new Date().toISOString(), evidenceReferences: [], controls: [], reasons: ["Mock unsupported model"] } } };
  await cockpit.store.saveMission(live);
  await page.route(`**/api/missions/${live.id}`, route => route.fulfill({ json: live }));
  await page.goto(`${cockpit.origin}/#key=${cockpit.accessKey}`);
  const register = page.locator(".panel").filter({ has: page.getByRole("heading", { name: "Registered-target environment register", exact: true }) });
  await expect(register).toContainText("2 registered targets");
  await expect(register).toContainText("Missing/unavailable stored analysis: 1/2");
  await expect(register).toContainText("Failed/cancelled latest stored run: 1/2");
  await expect(register).toContainText("all stored mission summaries via /api/state?history=all");
  await expect(register).toContainText("Unsupported column controls (known): 0/2; detail unknown: 2/2");
  await expect(register).toContainText("Independent sign-off unverified: 2/2");
  await expect(register).toContainText("not independent administrative discovery");
  await register.getByRole("button", { name: "Inspect latest evidence" }).click();
  await expect(register).toContainText("Unsupported column controls (known): 1/2; detail unknown: 1/2");
  await expect(register).toContainText("Column controls: UNSUPPORTED");
  await expect(register).toContainText("Site settings: COMPLETE; 4 records read; 4 Web API settings; pagination complete");
  await expect(register).toContainText("Settings diagnosis: VALID");
  await expect(register).toContainText("Roles and permissions: INCOMPLETE; 2 records; pagination complete");
});

async function tabTo(page: Page, control: Locator): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    await page.keyboard.press("Tab");
    if (await control.evaluate(element => element === document.activeElement)) return;
  }
  await expect(control, "Critical control must be reachable by keyboard").toBeFocused();
}

test("keyboard users can inspect registered scope and submit only a mock external declaration at desktop and mobile widths", async ({ page }) => {
  const planned = await synthetic();
  const live: Mission = { ...planned, mode: "live", status: "READY" };
  await page.route("**/api/state?history=all", route => route.fulfill({ json: {
    targets: [live.target], missions: [summarize(live)], profiles: [], journeys: [], capabilities: [], historyDiagnostics: [],
  } }));
  await page.route(`**/api/missions/${live.id}`, route => route.fulfill({ json: live }));
  await page.route("**/external-verify", route => route.fulfill({ status: 202, json: live }));
  const posts: string[] = [];
  page.on("request", request => { if (request.method() === "POST") posts.push(new URL(request.url()).pathname); });
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${cockpit.origin}/?keyboard=${width}#key=${cockpit.accessKey}`);
    const inspect = page.getByRole("button", { name: "Inspect latest evidence", exact: true });
    await expect(inspect).toBeVisible();
    await tabTo(page, inspect);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Verification dimensions", exact: true })).toBeVisible();
    await expect(page.getByText("CONFIG_VERIFIED means scoped configuration checks only", { exact: false })).toBeVisible();
    const plans = page.getByRole("navigation", { name: "Operations" }).getByRole("button", { name: "Change plans", exact: true });
    await tabTo(page, plans);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Manual handoff & recovery", exact: true })).toBeVisible();
    const note = page.getByLabel("External application description");
    await tabTo(page, note);
    await page.keyboard.type("Mock-only keyboard declaration, not tenant application evidence.");
    await page.keyboard.press("Tab");
    const confirmed = page.getByRole("checkbox", { name: /I declare this exact plan/ });
    await expect(confirmed).toBeFocused();
    await page.keyboard.press("Space");
    await page.keyboard.press("Tab");
    const submit = page.getByRole("button", { name: "Record declaration & verify" });
    await expect(submit).toBeFocused();
    await expect(submit).toBeInViewport({ ratio: 1 });
    const request = page.waitForRequest(request => request.url().endsWith("/external-verify") && request.method() === "POST");
    await page.keyboard.press("Enter");
    expect((await request).postDataJSON()).toMatchObject({ planHash: live.plan!.hash, confirmed: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    const submitBox = await submit.boundingBox();
    const noticeBox = await page.locator(".app-frame > .site-disclaimer").boundingBox();
    expect(submitBox && noticeBox && submitBox.y + submitBox.height <= noticeBox.y + 1).toBe(true);
    await expect(page.getByRole("button", { name: "Review batch", exact: true })).toHaveCount(0);
  }
  expect(posts).toEqual([`/api/missions/${live.id}/external-verify`, `/api/missions/${live.id}/external-verify`]);
});
