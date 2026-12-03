// Help (D37): the ? at the foot of the sidebar, the Help page, live troubleshooting, What's New and
// Report a Bug.
import { expect, test, type Page } from "@playwright/test";
import { go, open } from "./helpers";

const title = (page: Page) => page.locator(".content:visible h2.title").first();
async function helpMenu(page: Page) {
  await page.getByRole("button", { name: "Help", exact: true }).click();
  const m = page.getByRole("menu");
  await expect(m).toBeVisible();
  return m;
}

test("the ? opens the Help menu with the essentials", async ({ page }) => {
  await open(page);
  const m = await helpMenu(page);
  await expect(m.getByRole("menuitem")).toHaveText(["Dictate Anywhere", "Troubleshooting", "Keyboard Shortcuts", "Privacy", "What's New", "Show the Welcome Tour Again", "Report a Bug…"]);
  const box = await m.boundingBox();
  expect(box!.y + box!.height, "the menu stays inside the window").toBeLessThanOrEqual(page.viewportSize()!.height);
});

test("Help takes over the sidebar like Settings; ‹ Help and Esc go back, and Back reaches it", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await (await helpMenu(page)).getByRole("menuitem", { name: "Dictate Anywhere" }).click();
  await expect(title(page)).toHaveText("Dictate anywhere");
  await expect(page.locator(".help-page kbd")).toHaveText(["⌘", "B"]);
  for (const name of ["Notes", "Meetings", "Folders", "Ask", "Keyboard shortcuts", "Privacy", "What's new", "Troubleshooting"]) {
    await page.locator(".help-nav button.nav", { hasText: new RegExp(`^${name}$`) }).click();
    await expect(title(page)).toHaveText(name);
  }
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("Notes");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(title(page)).toHaveText("Troubleshooting");
  await page.locator(".help-nav .set-back").click(); // ‹ the page Help was opened from
  await expect(page.locator(".help-nav")).toHaveCount(0);
});

test("⌘? opens Help, and searching it narrows the guides", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Meta+Shift+Slash");
  await expect(page.locator(".help-nav")).toBeVisible();
  const search = page.getByRole("textbox", { name: "Search help" });
  await search.fill("paste");
  await expect(page.locator(".help-nav button.nav")).toHaveText(["Dictate anywhere", "Troubleshooting", "Report a bug…"]);
  await search.fill("zzz");
  await expect(page.getByText("No help matches.")).toBeVisible();
});

test("Troubleshooting checks things live, with the button that fixes anything amber", async ({ page }) => {
  await open(page, "/?noax");
  await (await helpMenu(page)).getByRole("menuitem", { name: "Troubleshooting" }).click();
  const row = (name: string) => page.getByRole("group", { name });
  await expect(row("Bingsu can't hear me").locator(".fx-state")).toHaveText("Microphone on");
  await expect(row("Bingsu can't hear me").locator(".fx-state")).toHaveClass(/ok/);
  await expect(row("My words don't appear where I'm typing").locator(".fx-state")).toHaveText("Accessibility off");
  await expect(row("My words don't appear where I'm typing").getByRole("button", { name: "Open System Settings" })).toBeVisible();
  await expect(row("Bingsu can't hear me").getByRole("button"), "nothing to fix, no button").toHaveCount(0);
  await expect(row("Nothing gets written down").locator(".fx-state")).toHaveText(/is ready$/);
  await row("Meetings don't get their names").getByRole("button", { name: "Connect calendar" }).click();
  await expect(page.locator(".set-page h2.title")).toHaveText("Calendar");
});

test("What's New shows once after an update, and Continue puts it away", async ({ page }) => {
  await open(page, "/?whatsnew");
  const sheet = page.getByRole("dialog", { name: "What's new in Bingsu" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Welcome to Bingsu 0.1.0");
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet).toHaveCount(0);
  await go(page, "Notes");
  await go(page, "Home");
  await expect(sheet).toHaveCount(0);
});

test("without an update, What's New doesn't interrupt", async ({ page }) => {
  await open(page);
  await expect(page.locator(".hm-stat").first()).toBeVisible(); // the app has settled
  await page.waitForTimeout(800); // the version check is async; give it time to (wrongly) show
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("the welcome tour opens again from Help", async ({ page }) => {
  await open(page);
  await (await helpMenu(page)).getByRole("menuitem", { name: "Show the Welcome Tour Again" }).click();
  await expect(page.locator(".ob-win .hello")).toBeVisible();
});

test("Report a Bug shows exactly what's included, and copies it", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await open(page);
  await (await helpMenu(page)).getByRole("menuitem", { name: "Report a Bug…" }).click();
  const sheet = page.getByRole("dialog", { name: "Report a bug" });
  const what = sheet.getByRole("textbox", { name: "What happened?" });
  await expect(what).toBeFocused();
  await what.fill("The chip didn't update after a rename.");
  const included = sheet.getByLabel("What's included");
  await expect(included).toContainText("Bingsu 0.2.0");
  await expect(included).toContainText("Recent log");
  await sheet.getByRole("checkbox", { name: "Include the recent log" }).uncheck();
  await expect(included).not.toContainText("Recent log");
  await expect(sheet.getByRole("button", { name: "Open on GitHub" })).toBeVisible();
  await sheet.getByRole("button", { name: "Copy report" }).click();
  await expect(sheet.getByRole("button", { name: "Copied" })).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("## What happened\n\nThe chip didn't update after a rename.");
  expect(text).toContain("Bingsu 0.2.0");
  expect(text).not.toContain("Recent log");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
});

test("Help opened while a meeting records keeps the timer in the title bar", async ({ page }) => {
  await open(page, "/?live");
  await (await helpMenu(page)).getByRole("menuitem", { name: "Dictate Anywhere" }).click();
  await expect(page.locator(".top").getByRole("button", { name: /12:34/ })).toBeVisible();
});
