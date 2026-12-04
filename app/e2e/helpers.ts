// Shared helpers for the UI tests.
import { expect, type Locator, type Page } from "@playwright/test";

/** Opens a dev-preview URL and waits for the app and its fonts. */
export async function open(page: Page, path = "/") {
  await page.goto(path);
  await page.locator(".win, .swin, .onb").first().waitFor();
  await page.evaluate(() => document.fonts.ready);
}

/** Clicks a sidebar item by its name (the rail keeps the names for VoiceOver). */
export async function go(page: Page, name: string) {
  await page.locator("nav.side button", { hasText: name }).first().click();
}

export async function box(l: Locator) {
  const b = await l.boundingBox();
  expect(b, "element is visible").not.toBeNull();
  return b!;
}

/** "#1D1D1F" or "rgb(29, 29, 31)" to [r, g, b]. */
export function rgb(color: string): [number, number, number] {
  const c = color.trim();
  if (c.startsWith("#")) {
    const h = c.slice(1, 7);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
  }
  const m = c.match(/[\d.]+/g)!.map(Number);
  return [m[0], m[1], m[2]];
}

export function contrast(a: string, b: string) {
  const lum = (c: [number, number, number]) => {
    const [r, g, b2] = c.map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The page's design token, as computed. */
export const token = (page: Page, name: string) => page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

/** Fails if the page, or any scrolling area, scrolls sideways. */
export async function expectNoSidewaysScroll(page: Page) {
  const wide = await page.evaluate(() => {
    const out: string[] = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push(`document ${document.documentElement.scrollWidth} > ${window.innerWidth}`);
    document.querySelectorAll<HTMLElement>(".scroll, .lib, .agenda, .sw-body, .onb-body").forEach((el) => {
      if (el.offsetParent && el.scrollWidth > el.clientWidth + 1) out.push(`${el.className} ${el.scrollWidth} > ${el.clientWidth}`);
    });
    return out;
  });
  expect(wide, "nothing scrolls sideways").toEqual([]);
}
