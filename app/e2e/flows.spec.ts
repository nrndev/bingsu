// The first run and the first-use sheets work end to end, and every button has a name.
import { expect, test } from "@playwright/test";
import { go, open } from "./helpers";

const pill = (page: import("@playwright/test").Page, payload: object) =>
  page.evaluate((p) => (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: object) => Promise<unknown> } }).__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "pill", payload: p }), payload);

test("the first run is three screens: you, permissions, then the hotkey for real", async ({ page }) => {
  await open(page, "/?setup");
  await expect(page.locator(".hello h1")).toHaveText("Just talk");
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveValue("Sam"); // from the Mac's account
  await expect(page.locator(".hello .lline")).toContainText("English and Hindi");
  await page.keyboard.press("Enter");
  await expect(page.locator(".ob-title")).toHaveText("Talk in any app");
  await expect(page.locator(".ob-foot")).toContainText("Downloading the transcription model"); // Whisper base: hears both
  await expect(page.locator(".o-perm .on")).toHaveCount(2);
  await expect(page.locator(".o-bubble")).toHaveText("Hi, Sam!", { timeout: 5000 }); // the mascot heard the mock mic
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.locator(".ob-title")).toHaveText("Hold to talk", { timeout: 15_000 });
  await expect(page.locator(".o-keyline kbd")).toHaveText(["⌘", "B"]);
  await pill(page, { state: "listening", level: 0.5, secs: 0.1, text: null });
  await pill(page, { state: "listening", level: 0.5, secs: 3, text: null });
  await page.getByRole("textbox", { name: "Try dictation here" }).fill("Yes, see you at three.");
  await pill(page, { state: "done", level: 0, secs: 3, text: null });
  await expect(page.locator(".ob-title")).toHaveText("All set, Sam");
  await expect(page.locator(".ob-text")).toContainText("5 words in 3 seconds");
  await page.getByRole("button", { name: "Start using Bingsu" }).click();
  await expect(page.locator(".hm h2.title")).toContainText("Sam");
});

test("permissions not allowed yet: Allow, the sleeping mascot, and where the Accessibility switch is", async ({ page }) => {
  await open(page, "/?setup&nomic&noax");
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(page.locator(".o-perm").first().getByRole("button", { name: "Allow" })).toBeVisible();
  await expect(page.locator(".o-bubble")).toHaveText("Zzz…");
  await expect(page.getByRole("button", { name: "Not now" })).toBeVisible();
  await page.locator(".o-perm").nth(1).getByRole("button", { name: "Allow" }).click();
  await expect(page.locator(".ob-note")).toContainText("In Accessibility, find Bingsu and turn it on.");
  await expect(page.locator(".o-settings .app.me")).toContainText("Bingsu");
});

test("Help's tour is the opening and Try it, without the setup screens", async ({ page }) => {
  await open(page);
  await page.getByRole("button", { name: "Help", exact: true }).click();
  await page.getByRole("menuitem", { name: "Show the Welcome Tour Again" }).click();
  await expect(page.locator(".hello h1")).toHaveText("Just talk");
  await expect(page.getByRole("textbox", { name: "Your name" })).toHaveCount(0);
  await page.getByRole("button", { name: "Show me" }).click();
  await expect(page.locator(".ob-title")).toHaveText("Hold to talk");
  await expect(page.locator(".ob-steps span")).toHaveCount(2);
  await page.getByRole("button", { name: "Not now" }).click();
  await page.getByRole("button", { name: "Start using Bingsu" }).click();
  await expect(page.locator(".ob-win")).toHaveCount(0);
});

test("Home lists what the first run left off, until it's on or hidden", async ({ page }) => {
  await open(page, "/?noax");
  const card = page.getByRole("region", { name: "Finish setup" });
  await expect(card.locator(".hm-head")).toHaveText(/Finish setup\s*1 left/);
  await expect(card).toContainText("Accessibility");
  await card.getByRole("button", { name: "Hide" }).click();
  await expect(card).toHaveCount(0);
});

test("Read aloud with no voice opens the voice picker, with one already chosen", async ({ page }) => {
  await open(page, "/?novoice");
  await go(page, "Notes");
  await page.getByRole("button", { name: "Read aloud" }).first().click();
  const sheet = page.getByRole("dialog", { name: "Pick a voice to read with" });
  await expect(sheet).toBeVisible();
  await expect(sheet.locator('[role="radio"][aria-checked="true"]')).toHaveCount(1);
  await expect(sheet.getByRole("button", { name: /^Use / })).toBeEnabled();
  await sheet.getByRole("button", { name: "Not now" }).click();
  await expect(sheet).toHaveCount(0);
});

test("the first meeting tests the sound, then offers the calendar", async ({ page }) => {
  await open(page, "/?empty");
  await go(page, "Meetings");
  await page.getByRole("button", { name: "Record meeting" }).click();
  const sheet = page.getByRole("dialog", { name: "Before your first meeting" });
  await sheet.getByRole("button", { name: "Test" }).click();
  await expect(sheet.getByRole("button", { name: "Continue" })).toBeVisible({ timeout: 8_000 });
  await sheet.getByRole("button", { name: "Continue" }).click();
  await expect(sheet.getByRole("button", { name: "Connect calendar" })).toBeVisible();
});

test("every visible button has a name", async ({ page }) => {
  await open(page);
  for (const name of ["Home", "Notes", "Meetings", "History", "Ask"]) {
    await go(page, name);
    const nameless = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("button")]
      .filter((b) => b.offsetParent && !(b.innerText.trim() || b.getAttribute("aria-label") || b.getAttribute("title")))
      .map((b) => b.outerHTML.slice(0, 80)));
    expect(nameless, `${name}: buttons without a name`).toEqual([]);
  }
});

test("a call starting offers to record it, and Not now puts it away", async ({ page }) => {
  await open(page, "/?call");
  const toast = page.locator(".toast", { hasText: "Zoom" });
  await expect(toast).toContainText("A Zoom call started. Record it?");
  await toast.getByRole("button", { name: "Not now" }).click();
  await expect(toast).toHaveCount(0);
});

test("a call that's on the calendar is named, and Start recording opens the meeting", async ({ page }) => {
  await open(page, "/?call=Weekly%20sync");
  const toast = page.locator(".toast", { hasText: "Weekly sync" });
  await expect(toast).toContainText("Weekly sync started on Zoom.");
  await toast.getByRole("button", { name: "Record meeting" }).click();
  await expect(toast).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Meeting title" })).toHaveValue("Design review");
});

test("Settings › Meetings has the call switch, and says what older Macs can't do", async ({ page }) => {
  await open(page);
  await page.locator("nav.side button", { hasText: "Settings" }).first().click();
  await page.locator(".set-nav button.nav", { hasText: /^Meetings$/ }).click();
  await expect(page.getByRole("switch", { name: "Ask to record when a call starts" })).toBeVisible();
  await open(page, "/?oldmac");
  await page.locator("nav.side button", { hasText: "Settings" }).first().click();
  await page.locator(".set-nav button.nav", { hasText: /^Meetings$/ }).click();
  await expect(page.getByText("Needs macOS 14.2 or later.", { exact: false })).toBeVisible();
});

test("⌘K finds what you said: a meeting by a word in it opens the meeting (D39)", async ({ page }) => {
  await open(page);
  await expect(page.locator("nav.side button", { hasText: /^Search$/ })).toHaveCount(0);
  await page.keyboard.press("Meta+k");
  const box = page.getByRole("dialog", { name: "Command palette" });
  await box.getByRole("combobox", { name: "Search everything" }).fill("launch");
  const hit = box.locator("li", { has: page.locator(".grp", { hasText: "Meeting" }) }).first();
  await expect(hit).toBeVisible();
  await hit.click();
  await expect(page.getByRole("textbox", { name: "Meeting title" })).toBeVisible();
});
