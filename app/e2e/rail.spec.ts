// The collapsed sidebar is a rail of centred icons under the traffic lights.
import { expect, test } from "@playwright/test";
import { box, go, open } from "./helpers";

test("hiding the sidebar leaves a compact, aligned rail that still navigates", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  const side = await box(page.locator("nav.side"));
  expect(side.width, "a compact rail").toBe(56);
  for (const b of await page.locator("nav.side button.nav").all()) {
    const r = await box(b);
    expect(Math.abs(r.x + r.width / 2 - (side.x + side.width / 2)), "icon is centred in the rail").toBeLessThanOrEqual(1);
    expect(await b.getAttribute("title"), "each icon is named").toBeTruthy();
  }
  await go(page, "History");
  await expect(page.locator(".content:visible h2.title")).toHaveText("History");
  await expect(page.getByRole("button", { name: "Hide sidebar" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show sidebar" }).click();
  expect((await box(page.locator("nav.side"))).width).toBe(216); // D38
  expect(await page.locator("nav.side button.nav").first().getAttribute("title")).toBeNull();
});
