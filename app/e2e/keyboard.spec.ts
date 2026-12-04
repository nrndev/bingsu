// UI review 2, batch 1: the keyboard reaches everything, and Esc closes only what's on top.
import { expect, test, type Page } from "@playwright/test";
import { go, open } from "./helpers";

const title = (page: Page) => page.locator(".content:visible h2.title").first();
const help = async (page: Page, item: string) => {
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
};

test("⌘J, ⌘1–4 and ⌘K leave Settings and Help", async ({ page }) => {
  await open(page);
  await go(page, "Settings");
  await expect(page.locator(".set-nav:not(.help-nav)")).toBeVisible();
  await page.keyboard.press("Meta+j");
  await expect(page.locator(".set-nav:not(.help-nav)")).toHaveCount(0);
  await expect(title(page)).toHaveText("Ask");

  await help(page, "Troubleshooting");
  await expect(page.locator(".help-nav")).toBeVisible();
  await page.keyboard.press("Meta+3");
  await expect(page.locator(".help-nav")).toHaveCount(0);
  await expect(title(page)).toHaveText("Meetings");

  await go(page, "Settings");
  await expect(page.locator(".set-nav:not(.help-nav)")).toBeVisible();
  await page.keyboard.press("Meta+k");
  await page.getByRole("combobox", { name: "Search everything" }).fill("History");
  await page.getByRole("option").filter({ hasText: "⌘4" }).click();
  await expect(page.locator(".set-nav:not(.help-nav)")).toHaveCount(0);
  await expect(title(page)).toHaveText("History");
});

test("Esc that closes ⌘K leaves the note recording; the next Esc stops it", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await page.locator(".top").getByRole("button", { name: "Record note" }).click();
  const stop = page.locator(".top .cluster button.primary");
  await expect(stop).toHaveText("Stop");
  await page.keyboard.press("Meta+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(stop, "still recording").toHaveText("Stop");
  await page.keyboard.press("Escape");
  await expect(page.locator(".top").getByRole("button", { name: "Record note" })).toBeVisible();
});

test("Esc in Settings closes Settings and leaves a note recording", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await page.locator(".top").getByRole("button", { name: "Record note" }).click();
  await expect(page.locator(".top .cluster button.primary")).toHaveText("Stop");
  await go(page, "Settings");
  await page.keyboard.press("Escape");
  await expect(page.locator(".set-nav:not(.help-nav)")).toHaveCount(0);
  await expect(page.locator(".top .cluster button.primary")).toHaveText("Stop");
});

test("shortcuts don't change the page behind an open sheet", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await page.getByRole("button", { name: "New folder" }).click();
  const sheet = page.locator(".scrim > .dialog");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Meta+3");
  await page.keyboard.press("Meta+k");
  await expect(sheet).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Command palette" })).toHaveCount(0);
  await expect(title(page)).toHaveText("Notes");
});

test("the shortcut list is grouped, and names ⌘F and ⌘?", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Meta+/");
  const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(sheet.locator("h4")).toHaveText(["Record", "Go to", "Find"]);
  await expect(sheet).toContainText("Search in a folder");
  await expect(sheet).toContainText("⌘?");
});

test("the voice picker takes the keyboard: focus on the chosen voice, arrows choose, Esc closes", async ({ page }) => {
  await open(page, "/?novoice");
  await go(page, "Notes");
  await page.getByRole("button", { name: "Read aloud" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Pick a voice to read with" });
  const checked = sheet.locator('[role="radio"][aria-checked="true"]');
  await expect(checked).toBeFocused();
  const before = await checked.textContent();
  await page.keyboard.press("ArrowDown");
  await expect(checked).toBeFocused();
  expect(await checked.textContent()).not.toBe(before);
  await expect(sheet.locator('[role="radio"][tabindex="0"]'), "one tab stop for the group").toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("the sound check starts on Test; Cancel is the way out and Esc closes it", async ({ page }) => {
  await open(page, "/?empty");
  await go(page, "Meetings");
  await page.getByRole("button", { name: "Record meeting" }).click();
  const sheet = page.getByRole("dialog", { name: "Before your first meeting" });
  await expect(sheet.getByRole("button", { name: "Test" })).toBeFocused();
  await expect(sheet.getByRole("button", { name: "Cancel" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Record anyway" })).not.toHaveClass(/outline/);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("a meeting's tabs move with the arrows, and its lines sit inside the card and play from the keyboard", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await page.locator(".lib .mrow").first().click();
  const transcript = page.getByRole("tab", { name: "Transcript" });
  await transcript.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "My notes" })).toBeFocused();
  await expect(page.getByRole("tab", { name: "My notes" })).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowLeft");
  await expect(transcript).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tabpanel")).toBeVisible();

  const card = await page.locator(".lines").boundingBox();
  const line = page.locator(".utt.playable").first();
  await expect(line).toHaveAttribute("tabindex", "0");
  const row = (await line.boundingBox())!;
  expect(row.x, "the line starts inside the card").toBeGreaterThanOrEqual(card!.x);
  expect(row.x + row.width, "and ends inside it").toBeLessThanOrEqual(card!.x + card!.width);
  await line.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
});

test("Help opened from Settings goes back to Settings", async ({ page }) => {
  await open(page);
  await go(page, "Settings");
  await help(page, "Troubleshooting");
  const back = page.locator(".help-nav .set-back");
  await expect(back).toHaveText("Settings");
  await back.click();
  await expect(page.locator(".set-nav:not(.help-nav)")).toBeVisible();
});

test("the meeting timer says it's recording", async ({ page }) => {
  await open(page, "/?live");
  await expect(page.locator(".top .live")).toHaveText(/^Recording \d+:\d\d/);
});
