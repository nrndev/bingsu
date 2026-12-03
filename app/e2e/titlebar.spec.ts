// The title bar (D34): Back and Forward after the sidebar toggle; Record for the page and ⋯ at the end.
import { expect, test, type Page } from "@playwright/test";
import { box, go, open } from "./helpers";

const back = (page: Page) => page.getByRole("button", { name: "Back", exact: true });
const forward = (page: Page) => page.getByRole("button", { name: "Forward", exact: true });
/** Home's title is a greeting. */
const HOME = /^(Good (morning|afternoon|evening)|Welcome to Bingsu)$/;
const heading = (page: Page) => page.locator(".content:visible h2.title, .content:visible input.title").first();
async function menu(page: Page) {
  await page.getByRole("button", { name: "More" }).click();
  const m = page.getByRole("menu");
  await expect(m).toBeVisible();
  return m;
}

test("Back and Forward retrace your steps, by click and by ⌘[ ⌘]", async ({ page }) => {
  await open(page);
  await expect(back(page)).toBeDisabled();
  await expect(forward(page)).toBeDisabled();
  await go(page, "Meetings");
  await go(page, "History");
  await back(page).click();
  await expect(heading(page)).toHaveText("Meetings");
  await back(page).click();
  await expect(heading(page)).toHaveText(HOME);
  await expect(back(page)).toBeDisabled();
  await forward(page).click();
  await expect(heading(page)).toHaveText("Meetings");
  await page.keyboard.press("Meta+BracketLeft");
  await expect(heading(page)).toHaveText(HOME);
  await page.keyboard.press("Meta+BracketRight");
  await expect(heading(page)).toHaveText("Meetings");
  await go(page, "Ask");
  await expect(forward(page), "going somewhere new drops Forward").toBeDisabled();
});

test("Back walks through Settings sections and sub-pages, then out", async ({ page }) => {
  await open(page);
  await go(page, "Settings");
  await page.locator(".set-nav button.nav", { hasText: /^General$/ }).click();
  await page.locator(".srow.drill", { hasText: "Languages you speak" }).click();
  await page.locator(".set-nav button.nav", { hasText: /^Dictation$/ }).click();
  const title = page.locator(".set-page h2.title");
  await back(page).click();
  await expect(title).toHaveText("Languages you speak");
  await back(page).click();
  await expect(title).toHaveText("General");
  await back(page).click();
  await expect(page.locator(".set-nav")).toHaveCount(0);
  await expect(heading(page)).toHaveText(HOME);
});

test("the arrows stay put when Settings opens", async ({ page }) => {
  await open(page);
  const before = await box(back(page));
  await go(page, "Settings");
  const after = await box(back(page));
  expect(after.x).toBe(before.x);
});

test("Start recording records a meeting on Meetings and a note everywhere else; Ready is gone", async ({ page }) => {
  await open(page);
  const top = page.locator(".top");
  await expect(top).not.toContainText("Ready");
  await expect(top.getByRole("button", { name: "Record note" })).toBeVisible();
  await go(page, "History");
  await expect(top.getByRole("button", { name: "Record note" })).toBeVisible();
  await go(page, "Meetings");
  await expect(top.getByRole("button", { name: "Record meeting" })).toBeVisible();
  await expect(top.getByRole("button", { name: /^Record (note|meeting)$/ }), "one Record at a time").toHaveCount(1);
  await page.locator(".lib .mrow").first().click();
  await expect(top.getByRole("button", { name: "Record meeting" })).toBeVisible();
  await expect(page.locator(".content:visible").getByRole("button", { name: /Record note|Record meeting|New note/ }), "the page has no Record of its own").toHaveCount(0);
});

test("Start recording on another page goes to Notes and starts listening", async ({ page }) => {
  await open(page);
  await go(page, "History");
  await page.locator(".top").getByRole("button", { name: "Record note" }).click();
  await expect(heading(page)).toHaveText("Notes");
  await expect(page.locator(".top .cluster button.primary")).toHaveText("Stop");
  await expect(page.locator(".top .cluster .live")).toBeVisible();
});

test("a recording meeting shows in the title bar everywhere; its page has Pause and Finish there", async ({ page }) => {
  await open(page, "/?live");
  const top = page.locator(".top");
  const timer = top.getByRole("button", { name: /12:34/ });
  await expect(timer).toBeVisible();
  await expect(top.getByRole("button", { name: /^Record (note|meeting)$/ }), "no Record while a meeting records").toHaveCount(0);
  await timer.click();
  await expect(top.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect(top.getByRole("button", { name: "Finish" })).toBeVisible();
  await expect(page.locator(".content:visible").getByRole("button", { name: "Finish" })).toHaveCount(0);
});

test("⋯ holds the meeting's actions, and the page doesn't repeat them", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await page.locator(".lib .mrow").first().click();
  await expect(page.locator(".content:visible").getByRole("button", { name: /Export|Move to Trash/ })).toHaveCount(0);
  const m = await menu(page);
  await expect(m.getByRole("menuitem")).toHaveText(["Rename", "Copy Transcript", "New Folder…", "Export…", "Move to Trash", "Keyboard Shortcuts", "Settings…"]);
  await expect(m.getByRole("menuitemcheckbox"), "Add to Folder lists every folder").toHaveText(["Acme", "Hiring", "Launch"]);
  await m.getByRole("menuitem", { name: "Rename" }).click();
  await expect(page.getByRole("textbox", { name: "Meeting title" })).toBeFocused();
});

test("Move to Trash leaves the meeting, and Back never returns to it", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await page.locator(".lib .mrow").first().click();
  await (await menu(page)).getByRole("menuitem", { name: "Move to Trash" }).click();
  await expect(heading(page)).toHaveText("Meetings");
  await back(page).click();
  await expect(heading(page)).toHaveText(HOME);
});

test("⋯ on Notes adds a note; in Settings it only has the shortcuts", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await expect(page.locator(".content:visible textarea").first()).toBeVisible();
  const before = await page.locator(".content:visible textarea").count();
  await (await menu(page)).getByRole("menuitem", { name: "New Note" }).click();
  await expect(page.locator(".content:visible textarea")).toHaveCount(before + 1);
  await go(page, "Settings");
  await expect((await menu(page)).getByRole("menuitem")).toHaveText(["Keyboard Shortcuts"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator(".set-nav"), "Esc closes the menu, not Settings").toBeVisible();
});

test("everything in the title bar is centred on it", async ({ page }) => {
  await open(page);
  const bar = await box(page.locator(".top"));
  for (const sel of [".top .side-toggle", ".top .navs button >> nth=0", ".top .cluster", '.top [aria-label="More"]']) {
    const b = await box(page.locator(sel));
    expect(Math.abs(b.y + b.height / 2 - (bar.y + bar.height / 2)), `${sel} is centred`).toBeLessThanOrEqual(1);
  }
});

test("the sun and moon flip Light and Dark, and Settings → General agrees", async ({ page }) => {
  await open(page);
  const top = page.locator(".top");
  const flip = top.getByRole("button", { name: /^(Dark|Light) mode$/ });
  const to = (await flip.getAttribute("aria-label"))!.startsWith("Dark") ? "dark" : "light";
  await flip.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", to);
  await expect(flip, "the button now offers the other one").toHaveAttribute("aria-label", to === "dark" ? "Light mode" : "Dark mode");
  await go(page, "Settings");
  await expect(page.getByRole("group", { name: "Appearance" }).getByRole("button", { name: to === "dark" ? "Dark" : "Light", exact: true })).toHaveAttribute("aria-pressed", "true");
  await flip.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", to === "dark" ? "light" : "dark");
});

test("Notes is just its title and notes; the voice is a ticked choice in ⋯", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await expect(page.locator(".content:visible .bar"), "no chips row").toHaveCount(0);
  const m = await menu(page);
  const voices = m.getByRole("menuitemcheckbox");
  await expect(voices.first()).toBeVisible();
  await expect(m.locator('[role="menuitemcheckbox"][aria-checked="true"]')).toHaveCount(1);
  const other = m.locator('[role="menuitemcheckbox"][aria-checked="false"]').first();
  const name = (await other.innerText()).trim();
  await other.click();
  await expect((await menu(page)).getByRole("menuitemcheckbox", { name })).toHaveAttribute("aria-checked", "true");
});

test("the title bar names the page, and collapsed it's one plain bar above the rail (D39)", async ({ page }) => {
  await open(page);
  const name = page.locator(".top .tb-title");
  await expect(name).toHaveText("Home");
  await go(page, "Meetings");
  await expect(name).toHaveText("Meetings");
  await go(page, "Acme");
  await expect(name).toHaveText("Acme");
  // Open: Back starts where the page does, right of the sidebar.
  const back = await page.getByRole("button", { name: "Back", exact: true }).boundingBox();
  const side = await page.locator("nav.side").boundingBox();
  expect(back!.x).toBeGreaterThan(side!.x + side!.width);
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  const bar = await page.locator(".top").evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bar).not.toBe("rgba(0, 0, 0, 0)");
});
