// Accessibility (P5.4): sheets keep the keyboard inside them, quiet text is still readable, and
// Reduce Motion stops every animation.
import { expect, test } from "@playwright/test";
import { contrast, open } from "./helpers";

test("Tab and Shift-Tab stay inside an open sheet", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "New folder" }).click();
  const sheet = page.getByRole("dialog", { name: "New folder" });
  for (let k = 0; k < 30; k++) await page.keyboard.press("Tab");
  expect(await sheet.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  for (let k = 0; k < 30; k++) await page.keyboard.press("Shift+Tab");
  expect(await sheet.evaluate((d) => d.contains(document.activeElement))).toBe(true);
});

test("muted labels on grey controls reach 4.5:1", async ({ page }) => {
  await open(page);
  await page.locator("nav.side button", { hasText: "Settings" }).first().click();
  const off = page.locator('.seg button[aria-pressed="false"]').first();
  const [fg, bg] = await off.evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.parentElement!).backgroundColor]);
  expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
});

test("with Reduce Motion on, nothing keeps moving: not the first run, not the mascot", async ({ browser }) => {
  const ctx = await browser.newContext({ baseURL: "http://localhost:1420", reducedMotion: "reduce", viewport: { width: 1100, height: 720 } });
  const page = await ctx.newPage();
  await open(page, "/?setup");
  await page.waitForTimeout(500);
  const moving = await page.evaluate(() => document.getAnimations().filter((a) => a.playState === "running" && (a.effect?.getTiming().iterations ?? 1) === Infinity).length);
  expect(moving).toBe(0);
  await ctx.close();
});
