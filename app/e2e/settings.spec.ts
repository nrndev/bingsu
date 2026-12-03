// Settings inside the main window (D33): the sidebar becomes the section list, sub-pages drill in,
// search filters and highlights, and Esc steps back out.
import { expect, test, type Page } from "@playwright/test";
import { box, expectNoSidewaysScroll, go, open } from "./helpers";

const SECTIONS = ["General", "Dictation", "Meetings", "Calendar", "Models", "AI", "AI apps", "Privacy", "Storage", "About"];

async function openSettings(page: Page) {
  await open(page);
  await go(page, "Settings");
  await expect(page.locator(".set-nav")).toBeVisible();
}
const title = (page: Page) => page.locator(".set-page h2.title");
const section = (page: Page, name: string) => page.locator(".set-nav button.nav", { hasText: new RegExp(`^${name}$`) });

test("Settings takes over the sidebar with ten sections and a way back", async ({ page }) => {
  await openSettings(page);
  await expect(page.locator(".set-nav button.nav")).toHaveText(SECTIONS);
  await expect(page.locator(".top .side-toggle"), "no sidebar toggle while in Settings").toBeHidden();
  await expect(page.locator(".set-nav .set-back"), "the back link names where it goes").toHaveText("Home");
  await page.locator(".set-nav .set-back").click();
  await expect(page.locator(".set-nav")).toHaveCount(0);
  await expect(page.locator(".content:visible h2.title")).toHaveText(/^(Good (morning|afternoon|evening)|Welcome to Bingsu)$/);
});

for (const name of SECTIONS) {
  test(`the ${name} section renders, centred, with nothing sideways`, async ({ page }) => {
    await openSettings(page);
    await section(page, name).click();
    await expect(section(page, name)).toHaveAttribute("aria-current", "page");
    await expect(title(page)).toHaveText(name);
    const c = await box(page.locator(".set-page"));
    const area = await box(page.locator(".main .scroll"));
    const left = c.x - area.x, right = area.x + area.width - (c.x + c.width);
    expect(Math.abs(left - right), "equal room on both sides").toBeLessThanOrEqual(16); // a scrollbar may take one side
    await expectNoSidewaysScroll(page);
    const nameless = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>(".set-page button")]
      .filter((b) => b.offsetParent && !(b.innerText.trim() || b.getAttribute("aria-label") || b.getAttribute("title"))).length);
    expect(nameless, "every button is named").toBe(0);
  });
}

test("a row with more inside drills in, and Esc steps back out", async ({ page }) => {
  await openSettings(page);
  await section(page, "General").click();
  await page.locator(".srow.drill", { hasText: "Languages you speak" }).click();
  await expect(title(page)).toHaveText("Languages you speak");
  await expect(page.getByRole("button", { name: "Back to General" })).toBeVisible();
  const head = await box(page.locator(".set-page h2.title"));
  const column = await box(page.locator(".set-page .grp-box").first());
  expect(head.x, "the sub-page title sits on the column's edge").toBeCloseTo(column.x, 0);
  await expect(page.locator(".lang").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("General");
  await page.keyboard.press("Escape");
  await expect(page.locator(".set-nav")).toHaveCount(0);
});

test("every model opens its own page", async ({ page }) => {
  await openSettings(page);
  await section(page, "Models").click();
  const first = page.locator(".set-page .srow.drill").first();
  const name = (await first.locator("b").innerText()).trim();
  await first.click();
  await expect(title(page)).toHaveText(name);
  await expect(page.locator(".set-page").getByText("Languages", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to Models" }).click();
  await expect(title(page)).toHaveText("Models");
});

test("search narrows the sections and highlights matching rows", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("textbox", { name: "Search settings" }).fill("microphone");
  const shown = await page.locator(".set-nav button.nav").allInnerTexts();
  expect(shown).toContain("Dictation");
  expect(shown).not.toContain("About");
  await section(page, "Dictation").click();
  await expect(page.locator(".srow.hit", { hasText: "Microphone" })).toBeVisible();
  await page.getByRole("textbox", { name: "Search settings" }).fill("zzzz");
  await expect(page.getByText("No settings match.")).toBeVisible();
});

test("⌘, opens Settings on the last section", async ({ page }) => {
  await openSettings(page);
  await section(page, "Privacy").click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Meta+Comma");
  await expect(title(page)).toHaveText("Privacy");
});

test("Appearance switches the theme at once", async ({ page }) => {
  await openSettings(page);
  await page.getByRole("button", { name: "Dark", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Light", exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("the hotkey shows as capitalised keycaps", async ({ page }) => {
  await openSettings(page);
  for (const k of await page.locator(".hk kbd").allInnerTexts()) expect(k[0], `${k} starts with a capital or a symbol`).toBe(k[0].toUpperCase());
});

test("the title bar is where the window is dragged from", async ({ page }) => {
  await open(page);
  await expect(page.locator(".top")).toHaveAttribute("data-tauri-drag-region", /.*/);
});

test("a download keeps showing in the status bar after you leave Settings (Yogurt #11)", async ({ page }) => {
  await openSettings(page);
  await section(page, "Models").click();
  const row = page.locator(".set-page .srow.drill", { hasText: /MB$/ }).first();
  const name = (await row.locator("b").innerText()).trim();
  await row.click();
  await page.getByRole("button", { name: /^Download / }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(page.locator(".set-nav")).toHaveCount(0);
  const note = page.locator(".foot .dl-note");
  await expect(note).toContainText(`Downloading ${name}`);
  await note.click();
  await expect(title(page)).toHaveText("Models");
});

test("Your tone is off until you turn it on, then sets a style per app (P7.7)", async ({ page }) => {
  await openSettings(page);
  await section(page, "Dictation").click();
  const tone = page.getByRole("switch", { name: "Tidy what you dictate" });
  await expect(tone).toHaveAttribute("aria-checked", "false");
  await tone.click();
  const mail = page.getByRole("combobox", { name: "Tone in Mail" });
  const needs = page.getByText("Needs an AI on this Mac");
  await expect(mail.or(needs)).toBeVisible();
  if (await mail.isVisible()) {
    await mail.selectOption("formal");
    await expect(mail).toHaveValue("formal");
  }
});
