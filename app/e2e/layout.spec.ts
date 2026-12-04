// Alignment: the page column is centred, the title bar lines up with the sidebar, and nothing overflows.
import { expect, test } from "@playwright/test";
import { box, expectNoSidewaysScroll, go, open } from "./helpers";

const SIZES = [{ width: 960, height: 640 }, { width: 1100, height: 720 }, { width: 1440, height: 900 }];
const PAGES = ["Notes", "History", "Ask"]; // Meetings shares its row with the agenda; its title edge is checked below

for (const size of SIZES) {
  test(`pages are centred and fit at ${size.width}×${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page);
    for (const name of PAGES) {
      await go(page, name);
      const content = page.locator(".content:visible").first();
      const c = await box(content);
      const area = await box(content.locator("xpath=..").first());
      const left = c.x - area.x, right = area.x + area.width - (c.x + c.width);
      expect(Math.abs(left - right), `${name}: equal room left (${left}) and right (${right})`).toBeLessThanOrEqual(1);
      await expect(content.locator("h2.title")).toHaveText(name);
      await expectNoSidewaysScroll(page);
    }
  });
}

test("the title bar spans the window, with the sidebar toggle just after the traffic lights", async ({ page }) => {
  await open(page);
  const top = await box(page.locator(".top"));
  const side = await box(page.locator("nav.side"));
  expect(top.x).toBe(0);
  expect(top.width).toBe(page.viewportSize()!.width);
  expect(side.y, "the sidebar starts under the title bar").toBeCloseTo(top.y + top.height, 0);
  const toggle = await box(page.locator(".top .side-toggle"));
  expect(toggle.x, "after the traffic lights (18 + 54 + 14)").toBe(86);
});

test("the page title and the toolbar share the column's edges", async ({ page }) => {
  await open(page);
  await go(page, "History");
  const content = page.locator(".content:visible").first();
  const pad = await content.evaluate((el) => parseFloat(getComputedStyle(el).paddingLeft));
  const c = await box(content);
  const title = await box(content.locator("h2.title"));
  const bar = await box(content.locator(".bar").first());
  const end = await box(content.locator(".bar .end").first());
  expect(title.x).toBeCloseTo(c.x + pad, 0);
  expect(bar.x).toBeCloseTo(c.x + pad, 0);
  expect(end.x + end.width).toBeCloseTo(c.x + c.width - pad, 0);
});

test("empty states sit in the middle of the column", async ({ page }) => {
  await open(page, "/?empty");
  for (const name of ["Notes", "History"]) {
    await go(page, name);
    const content = page.locator(".content:visible").first();
    const c = await box(content);
    const empty = await box(content.locator(".notes-empty b").first());
    expect(Math.abs(empty.x + empty.width / 2 - (c.x + c.width / 2)), `${name}'s empty state is centred`).toBeLessThanOrEqual(1);
  }
});

test("the agenda's header lines up with the Meetings title", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const title = await box(page.locator(".lib .bar").first());
  const head = await box(page.locator(".ag-head"));
  expect(Math.abs(head.y + head.height / 2 - (title.y + title.height / 2))).toBeLessThanOrEqual(2);
});

test("a day's meetings sit on one card that lines up with the day heading", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const day = await box(page.locator(".lib .day").first());
  const card = await box(page.locator(".lib .rows").first());
  expect(card.x, "the card starts where the heading does").toBeCloseTo(day.x, 0);
  const rows = page.locator(".lib .rows").first().locator(".mrow");
  for (const r of await rows.all()) { const b = await box(r); expect(b.x).toBeGreaterThan(card.x); expect(b.x + b.width).toBeLessThan(card.x + card.width); }
});

test("⋯ and the footer keep the same right inset", async ({ page }) => {
  await open(page);
  const top = await box(page.locator(".top"));
  const status = await box(page.locator('.top [aria-label="More"]'));
  const f = await box(page.locator(".foot"));
  const last = await box(page.locator(".foot .it").last());
  expect(top.x + top.width - (status.x + status.width)).toBeCloseTo(f.x + f.width - (last.x + last.width), 0);
});

test("the title bar doesn't repeat the page's name", async ({ page }) => {
  await open(page);
  await expect(page.locator(".top")).not.toContainText("Notes");
});

test("an idle Start recording button has no timer beside it", async ({ page }) => {
  await open(page);
  await expect(page.locator(".top .cluster .live")).toHaveCount(0);
  await expect(page.locator(".top .cluster button.primary")).toHaveText("Record note");
});

for (const size of SIZES) {
  test(`every page's title starts on the same edge at ${size.width}×${size.height} (#27)`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page);
    const x = async () => (await box(page.locator(".content:visible h2.title").first())).x;
    const edges: Record<string, number> = {};
    for (const name of ["Notes", "Meetings", "History", "Ask"]) { await go(page, name); edges[name] = await x(); }
    await page.locator("nav.side button", { hasText: "Settings" }).first().click();
    edges.Settings = await x();
    const want = edges.Notes;
    for (const [name, at] of Object.entries(edges)) expect(Math.abs(at - want), `${name}'s title at ${at}, Notes at ${want}`).toBeLessThanOrEqual(1);
  });
}

test("at 960 px the agenda folds into a Calendar button and meeting titles aren't cut (#30)", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await open(page);
  await go(page, "Meetings");
  const agenda = page.getByRole("complementary", { name: "Agenda" });
  await expect(agenda).toBeHidden();
  const titles = page.locator(".content:visible .rows .mrow .mt b");
  for (const t of await titles.all()) {
    const [sw, cw] = await t.evaluate((e) => [e.scrollWidth, e.clientWidth]);
    expect(sw, `"${await t.textContent()}" fits`).toBeLessThanOrEqual(cw);
  }
  await page.getByRole("button", { name: "Calendar" }).click();
  await expect(agenda).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(agenda).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 820 });
  await expect(agenda).toBeVisible();
  await expect(page.getByRole("button", { name: "Calendar", exact: true })).toBeHidden();
});
