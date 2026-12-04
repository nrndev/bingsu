// Animated icons (D34): an icon moves when you point at its button, and sits still with Reduce Motion.
import { expect, test, type Page } from "@playwright/test";
import { open } from "./helpers";

const gear = (page: Page) => page.locator("nav.side button", { hasText: "Settings" });
/** The gear's transforms; "none" for parts that aren't moved. */
const moves = async (page: Page) => {
  await expect(gear(page).locator("svg *").first()).toBeAttached();
  return gear(page).locator("svg *").evaluateAll((els) => els.map((e) => (e as SVGElement).style.transform || "none").filter((t) => t !== "none"));
};

test.describe("with motion", () => {
  test.use({ reducedMotion: "no-preference" });
  test("pointing at a button moves its icon", async ({ page }) => {
    await open(page);
    expect(await moves(page)).toEqual([]);
    await gear(page).hover();
    await expect.poll(() => moves(page)).not.toEqual([]);
  });
});

test("Reduce Motion keeps icons still", async ({ page }) => {
  await open(page); // the config asks for reduced motion
  await gear(page).hover();
  await page.waitForTimeout(300);
  expect(await moves(page)).toEqual([]);
});
