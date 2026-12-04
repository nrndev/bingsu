// Folders (D36), as journeys. The mock (devMock.ts) starts with Acme (meetings 2 and 3), Hiring (3)
// and Launch 🚀 (empty); "Design review" (1) is in no folder. Its rules match Rust's (db.rs).
import { expect, test, type Page } from "@playwright/test";
import { box, go, open } from "./helpers";

const folder = (page: Page, name: string) => page.locator("nav.side").getByRole("button", { name: new RegExp(`^${name}, \\d+ meetings?$`) });
const count = (page: Page, name: string) => folder(page, name).locator(".cnt");
const order = (page: Page) => page.locator("nav.side .nav.fold .fn").allInnerTexts();
const title = (page: Page) => page.locator(".content:visible h2.title").first();
async function contextMenu(page: Page, name: string) {
  await folder(page, name).click({ button: "right" });
  const m = page.getByRole("menu");
  await expect(m).toBeVisible();
  return m;
}
async function openMeeting(page: Page, name: string) {
  await go(page, "Meetings");
  await page.locator(".lib .mrow", { hasText: name }).click();
  await expect(page.getByRole("textbox", { name: "Meeting title" })).toHaveValue(name);
}
const chip = (page: Page) => page.locator(".content:visible .fchip");
const chipText = (page: Page) => page.locator(".content:visible .fchip .fchip-l");

test("make a folder in the sidebar: it opens empty, and Back returns to where I was", async ({ page }) => {
  await open(page);
  await go(page, "Notes");
  await page.getByRole("button", { name: "New folder" }).click();
  const sheet = page.getByRole("dialog", { name: "New folder" });
  await expect(sheet.getByRole("textbox", { name: "Folder name" })).toBeFocused();
  await sheet.getByRole("textbox", { name: "Folder name" }).fill("  Board  ");
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveCount(0);
  await expect(count(page, "Board")).toHaveText("0");
  await expect(title(page)).toHaveText("Board");
  await expect(folder(page, "Board")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("Nothing in Board yet")).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(title(page)).toHaveText("Notes");
});

test("naming: a blank name leaves Create off, a duplicate says so as you type, and Esc cancels", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "New folder" }).click();
  const sheet = page.getByRole("dialog", { name: "New folder" });
  const field = sheet.getByRole("textbox", { name: "Folder name" });
  const create = sheet.getByRole("button", { name: "Create folder" });
  await expect(field).toHaveAttribute("placeholder", "Folder name");
  await expect(create).toBeDisabled();
  await field.fill("   ");
  await page.keyboard.press("Enter");
  await expect(create).toBeDisabled();
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await field.fill("acme");
  await expect(sheet.getByRole("alert")).toHaveText("You already have a folder called Acme.");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(create).toBeDisabled();
  await field.fill("acme 2");
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await expect(create).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect(await order(page)).toEqual(["Acme", "Hiring", "Launch"]);
});

test("file a meeting from its page into one folder, then two, then take it out", async ({ page }) => {
  await open(page);
  await openMeeting(page, "Design review");
  await expect(chipText(page)).toHaveText("Add to folder");
  await chip(page).click();
  await page.getByRole("menuitemcheckbox", { name: "Acme" }).click();
  await expect(chipText(page)).toHaveText("Acme");
  await expect(count(page, "Acme")).toHaveText("3");
  await chip(page).click();
  await expect(page.getByRole("menuitemcheckbox", { name: "Acme" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemcheckbox", { name: "Hiring" }).click();
  await expect(chipText(page)).toHaveText("Acme + 1");
  await chip(page).click();
  await page.getByRole("menuitemcheckbox", { name: "Acme" }).click();
  await expect(chipText(page)).toHaveText("Hiring");
  await expect(count(page, "Acme")).toHaveText("2");
  await folder(page, "Hiring").click();
  await expect(page.locator(".content:visible .mrow", { hasText: "Design review" })).toBeVisible();
});

test("New Folder… from the chip makes the folder and files the meeting in one step", async ({ page }) => {
  await open(page);
  await openMeeting(page, "Design review");
  await chip(page).click();
  await page.getByRole("menuitem", { name: "New Folder…" }).click();
  const sheet = page.getByRole("dialog", { name: "New folder" });
  await expect(sheet).toContainText('"Design review" goes in it.');
  await sheet.getByRole("textbox", { name: "Folder name" }).fill("Board");
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveCount(0);
  await expect(chipText(page)).toHaveText("Board");
  await expect(count(page, "Board")).toHaveText("1");
});

test("⋯ on a meeting has Add to Folder too", async ({ page }) => {
  await open(page);
  await openMeeting(page, "Design review");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitemcheckbox", { name: "Launch" }).click();
  await expect(chipText(page)).toHaveText("Launch");
  await expect(count(page, "Launch")).toHaveText("1");
});

test("drag a meeting onto a folder to file it; dropping it again changes nothing", async ({ page }) => {
  await open(page);
  await go(page, "Meetings");
  const row = page.locator(".lib .mrow", { hasText: "Design review" });
  await row.dragTo(folder(page, "Launch"));
  await expect(count(page, "Launch")).toHaveText("1");
  await row.dragTo(folder(page, "Launch"));
  await expect(count(page, "Launch")).toHaveText("1");
  await expect(row.locator(".ftag")).toHaveText(["🚀Launch"]); // the folder's emoji, then its name
});

test("rename in place on the folder's page; Esc keeps the old name", async ({ page }) => {
  await open(page);
  await folder(page, "Acme").click();
  await page.locator(".content:visible .title-btn").click();
  const field = page.getByRole("textbox", { name: "Folder name" });
  await field.fill("Acme Inc");
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText("Acme Inc");
  await expect(folder(page, "Acme Inc")).toBeVisible();
  await page.locator(".content:visible .title-btn").click();
  await field.fill("Nope");
  await page.keyboard.press("Escape");
  await expect(title(page)).toHaveText("Acme Inc");
});

test("a folder's menu: Rename… in a sheet, and Move Up is off for the first folder", async ({ page }) => {
  await open(page);
  const m = await contextMenu(page, "Acme");
  await expect(m.getByRole("menuitem")).toHaveText(["Rename…", "Change Icon…", "Move Up", "Move Down", "Delete Folder…"]);
  await expect(m.getByRole("menuitem", { name: "Move Up" })).toBeDisabled();
  await m.getByRole("menuitem", { name: "Rename…" }).click();
  const sheet = page.getByRole("dialog", { name: "Rename Folder" });
  const field = sheet.getByRole("textbox", { name: "Folder name" });
  await expect(field).toHaveValue("Acme");
  await expect(field).toBeFocused();
  await expect(sheet.getByRole("tab"), "renaming doesn't show the icons").toHaveCount(0);
  await field.fill("Customers");
  await page.keyboard.press("Enter");
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(["Customers", "Hiring", "Launch"]);
});

test("a folder's ⋯ shows on hover in place of its count, and opens the same menu", async ({ page }) => {
  await open(page);
  const more = page.getByRole("button", { name: "Actions for Hiring" });
  await expect(more).toHaveCSS("opacity", "0");
  await folder(page, "Hiring").hover();
  await expect(more).toHaveCSS("opacity", "1");
  await expect(count(page, "Hiring")).toBeHidden();
  await more.click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Rename…", "Change Icon…", "Move Up", "Move Down", "Delete Folder…"]);
});

test("reorder with Move Down, Alt+arrows, and by dragging a folder", async ({ page }) => {
  await open(page);
  await (await contextMenu(page, "Acme")).getByRole("menuitem", { name: "Move Down" }).click();
  await expect.poll(() => order(page)).toEqual(["Hiring", "Acme", "Launch"]);
  await folder(page, "Launch").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => order(page)).toEqual(["Hiring", "Launch", "Acme"]);
  await folder(page, "Acme").dragTo(folder(page, "Hiring"));
  await expect.poll(() => order(page)).toEqual(["Acme", "Hiring", "Launch"]);
});

test("change a folder's icon to one of the 24, or to any emoji; Save keeps it, Cancel doesn't", async ({ page }) => {
  await open(page);
  const changeIcon = async () => {
    await (await contextMenu(page, "Acme")).getByRole("menuitem", { name: "Change Icon…" }).click();
    const sheet = page.getByRole("dialog", { name: "Change Icon" });
    await expect(sheet).toContainText("Acme");
    return sheet;
  };
  let sheet = await changeIcon();
  await expect(sheet.getByRole("tabpanel").getByRole("button")).toHaveCount(25); // the plain folder first, then the 24
  await sheet.getByRole("button", { name: "Rocket" }).click();
  await expect(sheet.locator(".fs-tile svg"), "the preview follows the choice").toHaveClass(/lucide-rocket/);
  await sheet.getByRole("button", { name: "Cancel" }).click();
  await expect(folder(page, "Acme").locator("svg")).not.toHaveClass(/lucide-rocket/);
  sheet = await changeIcon();
  await sheet.getByRole("button", { name: "Rocket" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(folder(page, "Acme").locator("svg")).toHaveClass(/lucide-rocket/);
  sheet = await changeIcon();
  await sheet.getByRole("tab", { name: "Emoji" }).click();
  await sheet.getByRole("button", { name: "bullseye" }).first().click();
  await page.keyboard.press("Enter");
  await expect(folder(page, "Acme").locator(".emo")).toHaveText("🎯");
  // Every emoji, found by its Unicode name; the last ones picked come first next time.
  sheet = await changeIcon();
  await expect(sheet.getByRole("tab", { name: "Emoji" }), "opens on the tab of the current icon").toHaveAttribute("aria-selected", "true");
  await expect(sheet.locator(".ep-sec").first().locator("h4")).toHaveText("Recently Used");
  await expect(sheet.locator(".ep-sec").first().getByRole("button")).toHaveText(["🎯"]);
  await sheet.getByRole("textbox", { name: "Search emoji" }).fill("woman tech");
  await sheet.getByRole("button", { name: "woman technologist" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(folder(page, "Acme").locator(".emo")).toHaveText("👩‍💻");
  sheet = await changeIcon();
  await sheet.getByRole("tab", { name: "Icons" }).click();
  await sheet.getByRole("button", { name: "Plain folder" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(folder(page, "Acme").locator(".emo")).toHaveCount(0);
});

test("a new folder can get its icon as it's made", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "New folder" }).click();
  const sheet = page.getByRole("dialog", { name: "New folder" });
  await sheet.getByRole("textbox", { name: "Folder name" }).fill("Ideas");
  await sheet.getByRole("tab", { name: "Emoji" }).click();
  await sheet.getByRole("button", { name: "light bulb" }).first().click();
  await expect(sheet.locator(".fs-name .emo"), "the field shows the choice").toHaveText("💡");
  await sheet.getByRole("button", { name: "Create folder" }).click();
  await expect(folder(page, "Ideas").locator(".emo")).toHaveText("💡");
});

test("the icon sheet keeps every choice inside it, on both tabs, without changing height", async ({ page }) => {
  await open(page);
  await (await contextMenu(page, "Acme")).getByRole("menuitem", { name: "Change Icon…" }).click();
  const sheet = page.getByRole("dialog", { name: "Change Icon" });
  const inside = async () => {
    const s = await box(sheet);
    for (const b of (await sheet.getByRole("tabpanel").getByRole("button").all()).slice(0, 40)) {
      const r = await box(b);
      expect(r.x + r.width).toBeLessThanOrEqual(s.x + s.width - 12);
      expect(r.x).toBeGreaterThanOrEqual(s.x + 12);
    }
    return s.height;
  };
  const icons = await inside();
  await sheet.getByRole("tab", { name: "Emoji" }).click();
  await expect(sheet.locator(".ep-sec h4").nth(1)).toHaveText("Smileys & Emotion");
  expect(await sheet.locator(".ep-sec button").count()).toBeGreaterThan(1800);
  expect(await inside()).toBe(icons);
  await sheet.getByRole("button", { name: "Flags", exact: true }).click();
  await expect(sheet.getByRole("button", { name: "Flags", exact: true })).toHaveAttribute("aria-current", "true");
  await sheet.getByRole("textbox", { name: "Search emoji" }).fill("zzqx");
  await expect(sheet.getByText("No emoji match “zzqx”.")).toBeVisible();
  expect(await inside()).toBe(icons);
});

test("a folder's color tints its icon in the sidebar and washes its page's tile", async ({ page }) => {
  await open(page);
  await expect(folder(page, "Acme").locator(".fi")).toHaveAttribute("style", /--folder-blue/);
  await (await contextMenu(page, "Hiring")).getByRole("menuitem", { name: "Change Icon…" }).click();
  const sheet = page.getByRole("dialog", { name: "Change Icon" });
  await expect(sheet.getByRole("radio", { name: "Orange" })).toHaveAttribute("aria-checked", "true");
  await sheet.getByRole("radio", { name: "Green" }).click();
  await expect(sheet.locator(".fs-tile")).toHaveAttribute("style", /--folder-green/);
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(folder(page, "Hiring").locator(".fi")).toHaveAttribute("style", /--folder-green/);
  await folder(page, "Hiring").click();
  await expect(page.locator(".content:visible .ttl-icon")).toHaveAttribute("style", /--folder-green/);
  await (await contextMenu(page, "Hiring")).getByRole("menuitem", { name: "Change Icon…" }).click();
  await sheet.getByRole("radio", { name: "Default" }).click();
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(folder(page, "Hiring").locator(".fi")).not.toHaveAttribute("style", /folder/);
});

test("deleting a folder asks first, keeps its meetings, and Back skips it", async ({ page }) => {
  await open(page);
  await folder(page, "Acme").click();
  await (await contextMenu(page, "Acme")).getByRole("menuitem", { name: "Delete Folder…" }).click();
  const ask = page.getByRole("alertdialog", { name: "Delete the folder “Acme”?" });
  await expect(ask).toContainText("Its 2 meetings stay in Meetings");
  await ask.getByRole("button", { name: "Cancel" }).click();
  await expect(folder(page, "Acme")).toBeVisible();
  await (await contextMenu(page, "Acme")).getByRole("menuitem", { name: "Delete Folder…" }).click();
  await ask.getByRole("button", { name: "Delete folder" }).click();
  await expect(folder(page, "Acme")).toHaveCount(0);
  await expect(title(page)).toHaveText("Meetings");
  await expect(page.locator(".lib .mrow")).toHaveCount(3);
  await expect(count(page, "Hiring")).toHaveText("1");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(title(page)).not.toHaveText("Acme");
});

test("an empty folder goes at once, with Undo that puts it back in its place", async ({ page }) => {
  await open(page);
  await (await contextMenu(page, "Hiring")).getByRole("menuitem", { name: "Move Down" }).click();
  await expect.poll(() => order(page)).toEqual(["Acme", "Launch", "Hiring"]);
  await (await contextMenu(page, "Launch")).getByRole("menuitem", { name: "Delete Folder…" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(["Acme", "Hiring"]);
  await page.getByRole("status").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => order(page)).toEqual(["Acme", "Launch", "Hiring"]);
  await expect(folder(page, "Launch").locator(".emo")).toHaveText("🚀");
});

test("search inside a folder finds only its meetings; ⌘F jumps there", async ({ page }) => {
  await open(page);
  await folder(page, "Acme").click();
  const rows = page.locator(".content:visible .mrow");
  await expect(rows).toHaveCount(2);
  await page.keyboard.press("Meta+f");
  await expect(page.getByRole("textbox", { name: "Search in Acme" })).toBeFocused();
  await page.keyboard.type("pricing");
  await expect(rows).toHaveText([/Customer call with Acme/]);
  await page.getByRole("textbox", { name: "Search in Acme" }).fill("zzz");
  await expect(page.getByText('No meetings in Acme match "zzz".')).toBeVisible();
  await expect(rows.locator(".ftag"), "nothing from other pages leaks in").toHaveCount(0);
});

test("the Trash: a filed meeting leaves its folders' counts, and Restore puts it back", async ({ page }) => {
  await open(page);
  await openMeeting(page, "Customer call with Acme");
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to Trash" }).click();
  await expect(count(page, "Acme")).toHaveText("1");
  await go(page, "Trash");
  await page.getByRole("button", { name: "Restore" }).first().click();
  await expect(count(page, "Acme")).toHaveText("2");
});

test("the rail shows folders as icons, named on hover, and still opens them", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Hide sidebar" }).click();
  const side = await box(page.locator("nav.side"));
  const acme = folder(page, "Acme");
  await expect(acme).toHaveAttribute("title", "Acme · 2 meetings");
  const r = await box(acme);
  expect(Math.abs(r.x + r.width / 2 - (side.x + side.width / 2))).toBeLessThanOrEqual(1);
  await expect(acme.locator(".fn")).toBeHidden();
  await acme.click();
  await expect(title(page)).toHaveText("Acme");
});

test("keyboard: Shift+F10 opens a folder's menu", async ({ page }) => {
  await open(page);
  await folder(page, "Hiring").focus();
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Rename" })).toBeVisible();
});

test("50 folders scroll inside the sidebar; Trash and Settings stay on screen", async ({ page }) => {
  await open(page, "/?folders50");
  await expect(page.locator("nav.side .nav.fold")).toHaveCount(50);
  const list = page.locator(".ws-list");
  const [sh, ch] = await list.evaluate((e) => [e.scrollHeight, e.clientHeight]);
  expect(sh).toBeGreaterThan(ch);
  for (const name of ["Trash", "Settings"]) await expect(page.locator("nav.side button", { hasText: name })).toBeInViewport();
});

test("a long name ends in … everywhere, and HTML in a name is only text", async ({ page }) => {
  await open(page);
  const long = "Quarterly business reviews with the regional partners in EMEA";
  const field = page.getByRole("dialog", { name: "New folder" }).getByRole("textbox", { name: "Folder name" });
  await page.getByRole("button", { name: "New folder" }).click();
  await field.fill(long + " and more and more");
  await expect(page.getByRole("alert")).toHaveText("Keep folder names to 60 characters or fewer.");
  await field.fill(long.slice(0, 60));
  await page.keyboard.press("Enter");
  const name = folder(page, long.slice(0, 60).trim()).locator(".fn");
  const [sw, cw] = await name.evaluate((e) => [e.scrollWidth, e.clientWidth]);
  expect(sw, "cut off with …").toBeGreaterThan(cw);
  expect((await box(name)).height, "one line").toBeLessThanOrEqual(22);
  const evil = '<img src=x onerror="window.__pwned=1">';
  await page.getByRole("button", { name: "New folder" }).click();
  await field.fill(evil);
  await page.keyboard.press("Enter");
  await expect(title(page)).toHaveText(evil);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  await expect(page.locator("nav.side img")).toHaveCount(0);
});

test("a folder's page and a meeting's page never show at once (distinct keys)", async ({ page }) => {
  await open(page);
  await folder(page, "Acme").click();
  await go(page, "Meetings");
  await page.locator(".lib .mrow", { hasText: "Design review" }).click();
  await expect(page.locator(".scroll > .content:visible")).toHaveCount(1);
  const head = await box(page.getByRole("textbox", { name: "Meeting title" }));
  expect(head.y, "the title sits at the top, with nothing above it").toBeLessThan(140);
});
