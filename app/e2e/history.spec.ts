// History (review #2, #45): deleting waits for Undo like notes, ⌘4 opens it, and ⌘K and ⌘J reach the rest.
import { expect, test } from "@playwright/test";
import { go, open } from "./helpers";

test("deleting a dictation can be undone, and stays deleted after 5 seconds", async ({ page }) => {
  await open(page);
  await go(page, "History");
  const rows = page.locator(".content:visible .hrow");
  const before = await rows.count();
  await rows.first().getByRole("button", { name: /delete/i }).click();
  await expect(rows).toHaveCount(before - 1);
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect(rows).toHaveCount(before);
  await rows.first().getByRole("button", { name: /delete/i }).click();
  await page.waitForTimeout(5500);
  await go(page, "Notes");
  await go(page, "History");
  await expect(rows).toHaveCount(before - 1);
});

test("⌘4 opens History; ⌘K finds History and folders; ⌘J puts the cursor in Ask", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Meta+4");
  await expect(page.locator(".content:visible h2.title")).toHaveText("History");
  await page.keyboard.press("Meta+k");
  const box = page.getByRole("dialog", { name: "Command palette" });
  await box.getByRole("combobox", { name: "Search everything" }).fill("acme");
  await box.locator("li", { has: page.locator(".grp", { hasText: "Folder" }) }).first().click();
  await expect(page.locator(".content:visible h2.title")).toHaveText("Acme");
  await page.keyboard.press("Meta+j");
  await expect(page.getByRole("textbox", { name: "Your question" })).toBeFocused();
});
