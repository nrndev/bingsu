// Home (D35): opens first; its numbers add up from known mock data (see devMock.ts, home_stats):
// the last 14 days have two 60-word dictations each (Slack, Mail) at 150 wpm; days 16–40 ago have
// one 100-word dictation every other day (Notes). Total 2,980 words in 1,192 s.
import { expect, test } from "@playwright/test";
import { go, open } from "./helpers";

const HOME = /^(Good (morning|afternoon|evening)|Welcome to Bingsu)$/;
const stat = (page: import("@playwright/test").Page, name: string) => page.getByRole("region", { name });

test("Home is first in the sidebar, the app opens on it, and ⌘1 ⌘2 ⌘3 go Home, Notes, Meetings", async ({ page }) => {
  await open(page);
  await expect(page.locator("nav.side button.nav").first()).toHaveText("Home");
  await expect(page.locator(".content:visible h2.title")).toHaveText(HOME);
  await page.keyboard.press("Meta+2");
  await expect(page.locator(".content:visible h2.title")).toHaveText("Notes");
  await page.keyboard.press("Meta+3");
  await expect(page.locator(".content:visible h2.title").first()).toHaveText("Meetings");
  await page.keyboard.press("Meta+1");
  await expect(page.locator(".content:visible h2.title")).toHaveText(HOME);
});

test("the three numbers add up", async ({ page }) => {
  await open(page);
  await expect(stat(page, "Words dictated").locator(".hm-big")).toHaveText("2,980");
  await expect(stat(page, "Speaking speed").locator(".hm-big")).toHaveText("150wpm");
  await expect(stat(page, "Speaking speed")).toContainText("3.8× faster than typing");
  // 2,980 words at 40 wpm is 74.5 min of typing; 1,192 s of talking is 19.9 min: 54 min saved.
  await expect(stat(page, "Time saved").locator(".hm-big")).toHaveText("54 min");
  const daysThisWeek = ((new Date().getDay() + 6) % 7) + 1; // Monday is 1
  await expect(stat(page, "Words dictated")).toContainText(`${(120 * daysThisWeek).toLocaleString()} this week`);
});

test("the streak counts 14 days, and today has an outline", async ({ page }) => {
  await open(page);
  const s = stat(page, "Streak");
  await expect(s).toContainText("14-day streak");
  await expect(s).toContainText("14-day streak, longest 14 days");
  await expect(s.locator(".hm-heat i.today")).toHaveCount(1);
  await expect(s.locator(".hm-heat i.today")).not.toHaveClass(/\bl0\b/);
  await expect(s.locator(".hm-heat i.today")).toHaveAttribute("title", /: 120 words$/);
  expect(await s.locator(".hm-heat .m").count(), "month names over the weeks").toBeGreaterThanOrEqual(5);
  const cols = await s.locator(".hm-heat i").evaluateAll((els) => new Set(els.map((e) => (e as HTMLElement).style.gridColumn)).size);
  expect(cols, "26 weeks").toBe(26);
});

test("where you dictate lists apps by words, ties alphabetically", async ({ page }) => {
  await open(page);
  const rows = stat(page, "Where you dictate").locator(".hm-app");
  await expect(rows.locator("span:first-child")).toHaveText(["Mail", "Slack", "Notes"]);
  await expect(rows.first().locator("em")).toHaveText("840");
  const [mail, notes] = [await rows.nth(0).locator(".bar i").boundingBox(), await rows.nth(2).locator(".bar i").boundingBox()];
  expect(mail!.width, "the longest bar is the busiest app").toBeGreaterThan(notes!.width);
});

test("meetings: how many, how long, and who talked", async ({ page }) => {
  await open(page);
  const m = stat(page, "Meetings");
  await expect(m).toContainText("3meetings");
  await expect(m).toContainText("1 h 30 min");
  await expect(m).toContainText("42% you");
  const bar = await m.locator(".split .bar").boundingBox(), me = await m.locator(".split .bar i").first().boundingBox();
  expect(me!.height, "the bar is drawn").toBeGreaterThanOrEqual(8);
  expect(Math.round((me!.width / bar!.width) * 100)).toBeGreaterThanOrEqual(41);
});

test("a new dictation shows on Home at once", async ({ page }) => {
  await open(page);
  await expect(stat(page, "Words dictated").locator(".hm-big")).toHaveText("2,980");
  await page.evaluate(() => (window as unknown as { __dictate: (w: number, a: string) => void }).__dictate(20, "Cursor"));
  await expect(stat(page, "Words dictated").locator(".hm-big")).toHaveText("3,000");
  await expect(stat(page, "Where you dictate").locator(".hm-app span:first-child")).toContainText(["Cursor"]);
});

test("the first day: no empty numbers, just the hotkey and a way to start", async ({ page }) => {
  await open(page, "/?empty");
  await expect(page.locator(".content:visible h2.title")).toHaveText("Welcome to Bingsu");
  for (const name of ["Words dictated", "Speaking speed", "Time saved"]) await expect(stat(page, name), "no card of dashes before the first dictation").toHaveCount(0);
  await expect(page.locator(".hm-tip kbd")).toHaveText(["⌘", "B"]);
  await expect(stat(page, "Meetings"), "no meetings card with no meetings").toHaveCount(0);
  await page.locator(".hm-tip").getByRole("button", { name: "record a note" }).click();
  await expect(page.locator(".content:visible h2.title")).toHaveText("Notes");
  await expect(page.locator(".top .cluster button.primary")).toHaveText("Stop");
});

test("meetings but no dictations: the meetings card still shows", async ({ page }) => {
  await open(page, "/?nodict");
  await expect(stat(page, "Meetings")).toContainText("3meetings");
  await expect(stat(page, "Speaking speed")).toHaveCount(0);
});

test("Home fits the default window without scrolling sideways, and its parts line up", async ({ page }) => {
  await open(page);
  const content = page.locator(".content:visible");
  const [sw, cw] = await content.evaluate((e) => [e.scrollWidth, e.clientWidth]);
  expect(sw).toBeLessThanOrEqual(cw);
  const stats = await page.locator(".hm-stat").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().top));
  expect(new Set(stats).size, "the three numbers sit on one row").toBe(1);
  await go(page, "Notes");
  await go(page, "Home");
  await expect(stat(page, "Streak")).toBeVisible();
});

test("Home always says how to dictate, and the title bar's button says what it records (D39)", async ({ page }) => {
  await open(page);
  await expect(page.locator(".hm-hint")).toContainText("in any app to dictate");
  await expect(page.locator(".hm-hint kbd")).toHaveText(["⌘", "B"]);
  await expect(page.locator(".top").getByRole("button", { name: "Record note" })).toBeVisible();
  await page.locator("nav.side button", { hasText: "Meetings" }).first().click();
  await expect(page.locator(".top").getByRole("button", { name: "Record meeting" })).toBeVisible();
});
