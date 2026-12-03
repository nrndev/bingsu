// The agenda's month: easy to read, ink numbers, only this month's weeks, times on one line.
import { expect, test } from "@playwright/test";
import { go, open } from "./helpers";

test("the month shows only its own days, all in ink", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const days = page.locator(".ag-cal button");
  const count = await days.count();
  const month = new Date(); // the agenda opens on this month
  expect(count, "one button per day of this month").toBe(new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate());
  const cells = await page.locator(".ag-cal > :not(.wd)").count();
  expect(cells % 7, "whole weeks").toBe(0);
  expect(cells / 7, "only the weeks this month needs").toBeLessThanOrEqual(6);
  const ink = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ink").trim());
  const colors = await page.locator('.ag-cal button:not([aria-current]):not([aria-pressed="true"]) b').evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).color))]);
  const hex = (c: string) => "#" + c.match(/\d+/g)!.slice(0, 3).map((n) => Number(n).toString(16).padStart(2, "0")).join("").toUpperCase();
  expect(colors.map(hex), "every number, weekends included, is ink").toEqual([ink.toUpperCase()]);
  const size = await page.locator(".ag-cal b").first().evaluate((e) => parseFloat(getComputedStyle(e).fontSize));
  expect(size, "numbers are easy to read").toBeGreaterThanOrEqual(13);
});

test("event times never wrap", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  for (const t of await page.locator(".ag-ev time").all()) {
    const h = await t.evaluate((e) => e.getBoundingClientRect().height);
    expect(h, "one line").toBeLessThanOrEqual(20);
  }
});

test("browsing months keeps whole weeks and today's marker", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  await expect(page.locator('.ag-cal [aria-current="date"]')).toHaveCount(1);
  await page.getByRole("button", { name: "Next month" }).click();
  expect((await page.locator(".ag-cal > :not(.wd)").count()) % 7).toBe(0);
  await expect(page.locator('.ag-cal [aria-current="date"]')).toHaveCount(0);
  await page.getByRole("button", { name: "Today" }).click();
  await expect(page.locator('.ag-cal [aria-current="date"]')).toHaveCount(1);
});

test("the whole agenda fits the default window, even in a six-week month", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const agenda = page.locator(".agenda");
  const fits = async () => { const [scroll, client] = await agenda.evaluate((el) => [el.scrollHeight, el.clientHeight]); expect(scroll, "nothing hidden below the fold").toBeLessThanOrEqual(client); };
  await fits();
  for (let i = 0; i < 12 && (await page.locator(".ag-cal > :not(.wd)").count()) < 42; i++) await page.getByRole("button", { name: "Next month" }).click();
  expect(await page.locator(".ag-cal > :not(.wd)").count(), "found a six-week month").toBe(42);
  await fits();
});

test("the calendar card reads on two short lines, with Connect calendar under them", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const button = page.locator(".ag-connect .btn");
  await expect(button).toHaveText("Connect calendar");
  const b = (await button.boundingBox())!;
  for (const sel of [".ag-connect > div > b", ".ag-connect > div > span"]) {
    const el = page.locator(sel).first();
    const [w, sw] = await el.evaluate((e) => [e.clientWidth, e.scrollWidth]);
    expect(sw, `${sel} fits without an ellipsis`).toBeLessThanOrEqual(w);
    const r = (await el.boundingBox())!;
    expect(r.height, `${sel} is one line`).toBeLessThanOrEqual(20);
    expect(r.y + r.height, `${sel} sits above the button`).toBeLessThanOrEqual(b.y);
  }
});
