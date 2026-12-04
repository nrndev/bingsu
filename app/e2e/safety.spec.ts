// Review batch 2: deleting for good asks first, permissions look the same everywhere, rows toggle
// their switches, languages show all, History links to its setting, and the pill says the whole fix.
import { expect, test } from "@playwright/test";
import { go, open } from "./helpers";

const settings = async (page: import("@playwright/test").Page, section: string) => {
  await page.locator("nav.side button", { hasText: "Settings" }).first().click();
  await page.locator(".set-nav button.nav", { hasText: new RegExp(`^${section}$`) }).click();
};

test("Delete forever asks first, and Cancel keeps the meeting", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await page.locator(".content:visible").getByText("Design review").first().click();
  await page.locator('.top [aria-label="More"]').click();
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  await go(page, "Trash");
  const row = page.locator(".content:visible .mrow", { hasText: "Design review" });
  await row.getByRole("button", { name: "Delete forever…" }).click();
  const sheet = page.getByRole("alertdialog", { name: "Delete “Design review” for good?" });
  await expect(sheet).toContainText("This can't be undone.");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: "Delete forever…" }).click();
  await sheet.getByRole("button", { name: "Delete forever" }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator(".content:visible .hint"), "the 30-day line is said once, by the empty state").toHaveCount(0);
});

test("with Accessibility off, Dictation and Privacy show the same Off row, and Paste waits", async ({ page }) => {
  await open(page, "/?noax");
  await settings(page, "Dictation");
  const ax = page.locator(".set-page .srow", { hasText: "Accessibility" });
  await expect(ax.locator(".pstate")).toHaveText("Off");
  await expect(ax.getByRole("button", { name: "Open System Settings" })).toBeVisible();
  const how = page.getByRole("group", { name: "How text arrives" });
  await expect(how.getByRole("button", { name: "Paste" })).toBeDisabled();
  await expect(how.getByRole("button", { name: "Copy only" })).toHaveAttribute("aria-pressed", "true");
  await page.locator(".set-nav button.nav", { hasText: /^Privacy$/ }).click();
  await expect(page.locator(".set-page .srow", { hasText: "Accessibility" }).locator(".pstate")).toHaveText("Off");
});

test("clicking a switch's row toggles it once", async ({ page }) => {
  await open(page);
  await settings(page, "General");
  const sw = page.getByRole("switch", { name: "Open at login" });
  const before = await sw.getAttribute("aria-checked");
  await page.locator(".set-page .srow", { hasText: "Open at login" }).locator("b").click();
  await expect(sw).not.toHaveAttribute("aria-checked", before!);
  await sw.click();
  await expect(sw).toHaveAttribute("aria-checked", before!);
});

test("languages: chosen ones carry a check, and Show all lists every one", async ({ page }) => {
  await open(page);
  await settings(page, "General");
  await page.locator(".set-page .srow.drill", { hasText: "Languages you speak" }).click();
  await expect(page.locator(".lang[aria-pressed=true] .i").first()).toBeVisible();
  const chips = page.locator(".lang");
  const shown = await chips.count();
  const more = page.getByRole("button", { name: /^Show all \d+ languages$/ });
  const total = Number((await more.textContent())!.match(/\d+/)![0]);
  await more.click();
  await expect(chips).toHaveCount(total);
  expect(total).toBeGreaterThan(shown);
});

test("History's keep line links to its setting", async ({ page }) => {
  await open(page);
  await go(page, "History");
  await page.locator(".kept").getByRole("button", { name: "Change" }).click();
  await expect(page.locator(".set-page h2.title")).toHaveText("Dictation");
});

test("the pill puts the problem and the fix on two lines, never cut off", async ({ page }) => {
  await page.goto("/#pill");
  await page.waitForFunction(() => (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
  await page.evaluate((payload) => (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "pill", payload }),
    { state: "faint", level: 0, secs: 1, text: "Didn't hear you. Check the mic in Settings → Dictation." });
  await expect(page.locator(".pill.says .msg b"), "a headline takes no full stop").toHaveText("Didn't hear you");
  await expect(page.locator(".pill.says .msg span")).toHaveText("Check the mic in Settings → Dictation.");
  const [sw, cw] = await page.locator(".pill .msg span").evaluate((e) => [e.scrollWidth, e.clientWidth]);
  expect(sw).toBeLessThanOrEqual(cw);
});
