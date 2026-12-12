import { test, expect } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runningCockpit, startCockpit } from "../cockpit/server.ts";
import { calculateBuildId } from "../cockpit/vite.config.ts";
import { missionSchema } from "../cockpit/types.ts";
import type { Mission } from "../cockpit/types.ts";

let cockpit: Awaited<ReturnType<typeof startCockpit>>;
let directory = "";
test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "power-pages-cockpit-ui-"));
  cockpit = await startCockpit({ root: resolve("."), port: 0, dataDirectory: directory, toolCapabilities: [] });
});
test.afterAll(async () => {
  await cockpit?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});
const headers = () => ({ Authorization: `Bearer ${cockpit.accessKey}` });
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
  await expect(page.getByText("npm run kit -- open", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Local access key")).not.toBeVisible();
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
