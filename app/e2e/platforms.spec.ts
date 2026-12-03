// v0.1.0 runs on Windows and Linux too. The preview pretends with ?os=, and the words, keys and steps follow.
import { expect, test } from "@playwright/test";
import { open } from "./helpers";

test("on Windows, the first run asks only for the microphone, and the shortcut is Ctrl+Shift+Space", async ({ page }) => {
  await open(page, "/?os=windows&setup");
  await expect(page.locator(".hello")).toContainText("Everything stays on your computer.");
  await page.getByRole("textbox", { name: "Your name" }).fill("Sam");
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.getByText("Talk in any app")).toBeVisible();
  await expect(page.getByText("Accessibility")).toHaveCount(0);
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Hold Ctrl+Shift+Space, say the line below")).toBeVisible();
});

test("on Linux, shortcuts say Ctrl, and Privacy has no Accessibility or Notifications rows", async ({ page }) => {
  await open(page, "/?os=linux");
  await page.keyboard.press("Control+/");
  const list = page.getByRole("dialog");
  await expect(list).toContainText("Ctrl+Shift+N");
  await expect(list).not.toContainText("⌘");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await page.locator(".set-nav button, nav button", { hasText: "Privacy" }).first().click();
  const body = page.locator(".set-page");
  await expect(body).toContainText("Microphone");
  await expect(body).not.toContainText("Accessibility");
  await expect(body).not.toContainText("Notifications");
  await expect(body).not.toContainText("Mac");
});

test("on Windows, a calendar is a private iCal link: a page's address is refused, a feed connects", async ({ page }) => {
  await open(page, "/?os=windows");
  await page.keyboard.press("Control+,");
  await page.locator(".set-nav button, nav button", { hasText: "Calendar" }).first().click();
  const field = page.getByRole("textbox", { name: "Calendar address" });
  await field.fill("https://calendar.google.com/calendar/u/0/r");
  await field.press("Enter");
  await expect(page.getByRole("alert")).toHaveText("That address isn't a calendar. Copy the iCal address, not the page's address.");
  await field.fill("webcal://calendar.google.com/calendar/ical/x/private-abc/basic.ics");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(page.getByText("Connected. The address is kept in this computer's keychain.")).toBeVisible();
  await expect(page.locator(".set-page")).not.toContainText("private-abc");
});
