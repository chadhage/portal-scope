import { test, expect } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

test("the informational page works independently at desktop and mobile sizes", async ({ page }) => {
  for (const [width, colorScheme] of [[320, "light"], [1280, "dark"]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme });
    await page.goto(pathToFileURL(resolve("docs", "index.html")).href);
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await expect(page.getByRole("heading", { level: 1, name: "PortalScope" })).toBeVisible();
    await expect(page.getByText("No live writes or production sign-off.", { exact: false })).toBeVisible();
    await expect(page.getByText("No license included.", { exact: false })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link", { name: "View on GitHub" })).toBeFocused();
    await expect(page.getByRole("figure")).toContainText("Example site setting");
  }
});
