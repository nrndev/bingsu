// The look: neutral greys with no hue, readable text, and no hairlines in the shell.
import { expect, test } from "@playwright/test";
import { contrast, open, rgb, token } from "./helpers";

const GREYS = ["--bg", "--chrome", "--card", "--well", "--float", "--ink", "--muted", "--written", "--line", "--control", "--control-hover", "--selected", "--accent-soft"];

test("every grey is neutral, with no pink hue", async ({ page }) => {
  await open(page);
  for (const name of GREYS) {
    const [r, g, b] = rgb(await token(page, name));
    expect(Math.max(r, g, b) - Math.min(r, g, b), `${name} is grey`).toBeLessThanOrEqual(3);
  }
  // What's actually painted: the window, the sidebar and the current page's highlight.
  for (const sel of ["body", ".side", '.nav[aria-current="page"]']) {
    const [r, g, b] = rgb(await page.locator(sel).first().evaluate((el) => getComputedStyle(el).backgroundColor));
    expect(Math.max(r, g, b) - Math.min(r, g, b), `${sel} is grey`).toBeLessThanOrEqual(3);
  }
});

test("text is readable on every ground", async ({ page }) => {
  await open(page);
  for (const ground of ["--bg", "--chrome", "--card"]) {
    expect(contrast(await token(page, "--muted"), await token(page, ground)), `muted on ${ground}`).toBeGreaterThanOrEqual(4.5);
    expect(contrast(await token(page, "--ink"), await token(page, ground)), `ink on ${ground}`).toBeGreaterThanOrEqual(12);
  }
});

test("the shell has no lines: one ground, with white cards on it (D35)", async ({ page }) => {
  await open(page);
  for (const sel of [".top", ".side", ".side-foot", ".foot"]) {
    const widths = await page.locator(sel).first().evaluate((el) => {
      const s = getComputedStyle(el);
      return [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth];
    });
    expect(widths, `${sel} has no borders`).toEqual(["0px", "0px", "0px", "0px"]);
  }
});

test("strawberry is only on primary actions", async ({ page }) => {
  await open(page);
  const strawberry = rgb(await token(page, "--primary")).join(",");
  const painted = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((el) => el.offsetParent && !el.closest("svg, .mascot"))
    .flatMap((el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.color].map((c) => ({ c, cls: `${el.tagName.toLowerCase()}.${el.className}` })); }));
  const pink = painted.filter(({ c }) => (c.match(/\d+/g) ?? []).slice(0, 3).join(",") === strawberry).map(({ cls }) => cls);
  // The Record button and the day's date are the only strawberry on the Notes page.
  for (const cls of pink) expect(cls, "strawberry only on Record").toMatch(/primary|button\.primary|cluster/);
});
