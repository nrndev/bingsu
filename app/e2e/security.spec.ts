// DAST for the page (docs/SECURITY.md): with ?hostile, every text that comes from outside Bingsu
// (what people said, calendar invites, AI answers and summaries, AI app names) carries markup,
// script links, Markdown tricks, RTL overrides and an endless word (see EVIL in src/devMock.ts).
// None of it may run, turn into elements, or push the page sideways.
import { expect, test, type Page } from "@playwright/test";
import { expectNoSidewaysScroll, go, open } from "./helpers";

/** Fails if a payload ran, or became an element or attribute instead of text. */
async function expectInert(page: Page, where: string) {
  const found = await page.evaluate(() => {
    const bad: string[] = [];
    const ran = (window as { __pwned?: string }).__pwned;
    if (ran) bad.push(`ran: ${ran}`);
    for (const el of document.querySelectorAll("body *")) {
      for (const a of el.attributes) {
        if (a.name.startsWith("on")) bad.push(`<${el.tagName.toLowerCase()} ${a.name}>`);
        if (/^\s*javascript:/i.test(a.value) && ["href", "src", "action", "formaction", "xlink:href"].includes(a.name)) bad.push(`${a.name}=${a.value.slice(0, 40)}`);
      }
      if (["IFRAME", "OBJECT", "EMBED"].includes(el.tagName) || (el.tagName === "SCRIPT" && el.textContent?.includes("__pwned"))) bad.push(el.tagName);
      if (el.tagName === "IMG" && el.getAttribute("src") === "x") bad.push("<img src=x>");
    }
    return bad;
  });
  expect(found, `${where}: nothing from the payload is live`).toEqual([]);
  await expect(page.getByText("onerror=", { exact: false }).filter({ visible: true }).first(), `${where}: the payload is shown, as text`).toBeVisible();
}

/** onmouseover would fire here if a <b onmouseover> had been created. */
async function hoverBold(page: Page) {
  for (const b of await page.locator(".content:visible b").all()) await b.hover({ timeout: 2000 }).catch(() => {});
}

/** Each page that shows outside text, opened in turn; `check` runs on each. */
async function walk(page: Page, check: (where: string) => Promise<void>) {
  await open(page, "/?hostile");
  await go(page, "Notes");
  await check("Notes");
  await go(page, "Meetings");
  await check("Meetings and the agenda");
  await page.locator(".mrow").first().click();
  await expect(page.getByRole("tab", { name: "Transcript" })).toBeVisible();
  await check("Transcript");
  for (const tab of ["My notes", "Summary"]) {
    await page.getByRole("tab", { name: tab }).click();
    await check(tab);
  }
  await go(page, "History");
  await check("History");
  // Search lives in ⌘K now (D39): what you said comes back as plain text.
  await page.keyboard.press("Meta+k");
  await page.getByRole("combobox", { name: "Search everything" }).or(page.getByRole("combobox", { name: "Search everything" })).fill("launch");
  await expect(page.locator(".palette li .grp", { hasText: /Meeting|Note|Dictation/ }).first()).toBeVisible();
  await check("Search");
  await page.keyboard.press("Escape");
  await go(page, "Ask");
  await page.getByRole("textbox", { name: "Your question" }).fill("What did we decide?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(page.locator("button.cite").first(), "[1] became a citation button, not a link").toBeVisible();
  await check("Ask");
  await page.locator("button.cite").first().click();
  await expect(page.getByRole("dialog", { name: "Excerpt 1" })).toBeVisible();
  await check("the cited excerpt");
  await go(page, "Settings");
  await page.locator(".set-nav button.nav", { hasText: /^AI apps$/ }).click();
  await expect(page.getByText("Connected now:", { exact: false })).toBeVisible();
  await check("Settings → AI apps");
}

test("hostile text from meetings, calendars, AI answers and AI apps never runs or becomes markup", async ({ page }) => {
  await walk(page, async (where) => {
    await hoverBold(page);
    await expectInert(page, where);
  });
});

test("Markdown in a summary makes bold text, never the <b> inside it", async ({ page }) => {
  await open(page, "/?hostile");
  await go(page, "Meetings");
  await page.locator(".mrow").first().click();
  await page.getByRole("tab", { name: "Summary" }).click();
  const bold = page.locator(".summary b").filter({ visible: true }).first();
  await expect(bold).toContainText('<b onmouseover="window.__pwned');
  expect(await bold.evaluate((b) => b.children.length), "the <b> inside is text").toBe(0);
});

// Finding S8 in docs/SECURITY.md: one endless word (a calendar title, a pasted link) widened the
// meeting page, Summary, History and Ask until they scrolled sideways. Fixed in App.css (.content).
test("an endless word never pushes a page sideways", async ({ page }) => {
  await walk(page, () => expectNoSidewaysScroll(page));
});
