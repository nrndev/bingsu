// UI review 2, batches 2 and 3: an honest first run, notes in the Trash, Undo for meetings, one
// permission look, and the small things.
import { expect, test, type Page } from "@playwright/test";
import { go, open } from "./helpers";

const pill = (page: Page, payload: object) =>
  page.evaluate((p) => (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "pill", payload: p }), payload);
const settings = async (page: Page, section: string) => {
  await go(page, "Settings");
  await page.locator(".set-nav button.nav", { hasText: new RegExp(`^${section}$`) }).click();
};

test("Try it shows the missing permission under the message, and skipping ends on Almost set", async ({ page }) => {
  await open(page, "/?setup&noax");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.locator(".ob-title")).toHaveText("Hold to talk", { timeout: 15_000 });
  await pill(page, { state: "listening", level: 0.5, secs: 0.1, text: null });
  await pill(page, { state: "listening", level: 0.5, secs: 3, text: null });
  await pill(page, { state: "done", level: 0, secs: 3, text: null }); // the box stays empty: macOS didn't let it type
  const note = page.locator(".ob-note");
  await expect(note).toContainText("won't let it type yet");
  await expect(note, "no screen to go back to").not.toContainText("previous screen");
  await expect(note.locator(".o-perm", { hasText: "Accessibility" }).getByRole("button", { name: "Allow" })).toBeVisible();

  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.locator(".ob-title")).toHaveText("Almost set, Sam");
  await expect(page.locator(".ob-text")).toContainText("still needs Accessibility");
  await expect(page.locator(".o-menu"), "the menu as built").toContainText("Quit Bingsu");
  await expect(page.locator(".o-menu")).not.toContainText("Start Dictating");
  await expect(page.locator(".ob-keys")).toContainText("Record note");
});

test("with both permissions on, skipping Try it still ends on All set", async ({ page }) => {
  await open(page, "/?setup");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".ob-title")).toHaveText("Hold to talk", { timeout: 15_000 });
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.locator(".ob-title")).toHaveText("All set, Sam");
});

test("the voice check uses the first run's layout, and Done goes back", async ({ page }) => {
  await open(page, "/?recheck");
  await expect(page.locator(".ob-title")).toHaveText("Check your voice", { timeout: 5000 });
  await expect(page.locator(".vc-card .sentences p")).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.locator(".win")).toBeVisible();
});

test("the first run's foot shows in the smallest window", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await open(page, "/?setup&nomic&noax");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.locator(".o-perm").nth(1).getByRole("button", { name: "Allow" }).click();
  const foot = (await page.locator(".ob-foot").boundingBox())!;
  expect(foot.y + foot.height, "the step bar is inside the window").toBeLessThanOrEqual(640);
});

test("a meeting moved to Trash says so, and Undo brings it back", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await page.locator(".content:visible").getByText("Design review").first().click();
  await page.locator('.top [aria-label="More"]').click();
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  const toast = page.locator(".toast", { hasText: "moved to Trash" });
  await expect(toast).toHaveText(/“Design review” moved to Trash\./);
  await toast.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByRole("textbox", { name: "Meeting title" })).toHaveValue("Design review");
  await go(page, "Trash");
  await expect(page.locator(".content:visible .mrow", { hasText: "Design review" })).toHaveCount(0);
});

test("a deleted note waits in the Trash; Restore brings it back and Delete forever asks", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  const card = page.locator(".note", { hasText: "send the invoice" });
  await card.hover();
  await card.getByRole("button", { name: "Delete note" }).click();
  await expect(page.locator(".content:visible")).toContainText("Note moved to Trash.");
  await page.waitForTimeout(500); // the note list saves 300 ms after it changes
  await go(page, "Trash");
  const row = page.locator(".content:visible .mrow", { hasText: "send the invoice" });
  await expect(row).toContainText("Note,");
  await row.getByRole("button", { name: "Restore" }).click();
  await expect(row).toHaveCount(0);
  await go(page, "Notes");
  await expect(page.locator(".note", { hasText: "send the invoice" })).toBeVisible();

  await page.locator(".note", { hasText: "send the invoice" }).hover();
  await page.locator(".note", { hasText: "send the invoice" }).getByRole("button", { name: "Delete note" }).click();
  await page.waitForTimeout(500);
  await go(page, "Trash");
  await row.getByRole("button", { name: "Delete forever…" }).click();
  const sheet = page.getByRole("alertdialog", { name: "Delete this note for good?" });
  await sheet.getByRole("button", { name: "Delete forever" }).click();
  await expect(row).toHaveCount(0);
});

test("permissions that are on read On with a dot, as Off does", async ({ page }) => {
  await open(page);
  await settings(page, "Privacy");
  await expect(page.locator(".set-page .srow", { hasText: "Microphone" }).locator(".pstate.ok")).toHaveText("On");
  await expect(page.locator(".set-page .srow", { hasText: "Accessibility" }).locator(".pstate.ok")).toHaveText("On");
  await expect(page.locator(".set-page .ok-state", { hasText: "Allowed" })).toHaveCount(0);
});

test("History's play pill sits beside the time, as on Notes", async ({ page }) => {
  await open(page);
  await go(page, "History");
  const bar = page.locator(".hrow .acts").first();
  const stat = (await bar.locator(".stat").boundingBox())!, play = (await bar.locator(".playpill").boundingBox())!;
  const read = (await bar.getByRole("button", { name: "Read aloud" }).boundingBox())!;
  expect(play.x - (stat.x + stat.width), "the pill follows the time").toBeLessThan(20);
  expect(read.x, "the actions sit to the right").toBeGreaterThan(play.x + play.width + 20);
});

test("Help's Settings paths open the section", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await page.getByRole("menuitem", { name: "Dictate Anywhere" }).click();
  await page.locator(".help-nav button.nav", { hasText: /^Ask$/ }).click();
  await page.getByRole("button", { name: "Settings → AI" }).click();
  await expect(page.locator(".set-page h2.title")).toHaveText("AI");
});

test("Models tags the speech model that suits your languages", async ({ page }) => {
  await open(page);
  await settings(page, "Models");
  await expect(page.locator(".set-page .rec-tag")).toHaveCount(1);
  await expect(page.locator(".set-page")).not.toContainText("I'd pick");
});

test("Home says its speed once", async ({ page }) => {
  await open(page);
  await expect(page.locator(".hm-sub")).not.toContainText("typing you didn't do");
});
