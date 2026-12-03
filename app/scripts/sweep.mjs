// UI sweep (npm run sweep, with `npm run dev` running): every page and sheet at the smallest and
// default window sizes, light and dark. Reports elements clipped by a parent that hides overflow,
// sideways scrolling, and dialogs or menus that leave the window. Read-only: uses the dev mock.
import { chromium } from "@playwright/test";

const SKIP = [".snow", ".confetti", ".sr-only", ".hm-heat-wrap", ".ob-drag", ".hm-heat .m"];
async function check(page) {
  return page.evaluate((skip) => {
    const out = [];
    const desc = (el) => {
      const c = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      const label = el.getAttribute("aria-label") || (el.textContent || "").trim().slice(0, 24);
      return `${el.tagName.toLowerCase()}${c}${label ? ` "${label}"` : ""}`;
    };
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]"); };
    const reported = new Set();
    for (const el of document.querySelectorAll("body *")) {
      if (!shown(el) || skip.some((s) => el.closest(s)) || reported.has(el.parentElement)) continue;
      if (getComputedStyle(el).position === "fixed") continue;
      const r = el.getBoundingClientRect();
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.position === "fixed" || /(auto|scroll)/.test(cs.overflowX)) break;
        if (/(hidden|clip)/.test(cs.overflowX)) {
          const pr = p.getBoundingClientRect();
          if (r.right > pr.right + 2 || r.left < pr.left - 2) { out.push(`clipped: ${desc(el)} in ${desc(p)} (${Math.round(r.right - pr.right)}px)`); reported.add(el); }
          break;
        }
      }
    }
    for (const s of document.querySelectorAll("body *")) {
      if (!shown(s) || skip.some((x) => s.closest(x))) continue;
      const cs = getComputedStyle(s);
      if (/(auto|scroll)/.test(cs.overflowX) && s.scrollWidth > s.clientWidth + 2) out.push(`sideways scroll: ${desc(s)} (${s.scrollWidth - s.clientWidth}px)`);
    }
    for (const d of document.querySelectorAll(".dialog, [role=menu], .toast")) {
      if (!shown(d)) continue;
      const r = d.getBoundingClientRect();
      if (r.bottom > innerHeight + 1 || r.top < -1 || r.right > innerWidth + 1) out.push(`off-window: ${desc(d)} (bottom ${Math.round(r.bottom)} of ${innerHeight})`);
    }
    return [...new Set(out)];
  }, SKIP);
}

const nav = (page, name) => page.locator("nav.side button", { hasText: name }).first().click();
const wait = (page, ms = 350) => page.waitForTimeout(ms);
const STATES = [
  ["Home", async (p) => { await p.goto("/"); }],
  ["⌘K search", async (p) => { await p.keyboard.press("Meta+k"); await p.getByRole("combobox", { name: "Search everything" }).fill("launch"); await p.waitForTimeout(400); }],
  ["Notes", async (p) => { await p.keyboard.press("Escape"); await nav(p, "Notes"); }],
  ["Meetings", async (p) => { await nav(p, "Meetings"); }],
  ["Meeting page", async (p) => { await p.locator(".content:visible").getByText("Design review").first().click(); }],
  ["History", async (p) => { await nav(p, "History"); }],
  ["Ask", async (p) => { await nav(p, "Ask"); }],
  ["Folder page", async (p) => { await nav(p, "Acme"); }],
  ["Trash", async (p) => { await nav(p, "Trash"); }],
  ["New Folder sheet", async (p) => { await p.getByRole("button", { name: "New folder" }).click(); }],
  ["New Folder emoji tab", async (p) => { await p.getByRole("tab", { name: "Emoji" }).click(); }],
  ["Settings", async (p) => { await p.keyboard.press("Escape"); await nav(p, "Settings"); }],
  ...["General", "Dictation", "Meetings", "Calendar", "Models", "AI", "AI apps", "Privacy", "Storage", "About"].map((s) => [`Settings › ${s}`, async (p) => { await p.locator(".set-nav button.nav", { hasText: new RegExp(`^${s}$`) }).click(); }]),
  ...[["General", "Languages you speak"], ["Dictation", "Your words"], ["Models", "Whisper base"], ["AI apps", "Add Bingsu to an app"]].map(([s, row]) => [`Settings › ${s} › ${row}`, async (p) => {
    await p.locator(".set-nav button.nav", { hasText: new RegExp(`^${s}$`) }).click();
    await p.locator(".set-page .srow.drill", { hasText: row }).first().click();
  }]),
  ["Help menu", async (p) => { await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Help", exact: true }).click(); }],
  ["Help › Dictate anywhere", async (p) => { await p.getByRole("menuitem", { name: "Dictate Anywhere" }).click(); }],
  ...["Notes", "Meetings", "Folders", "Ask", "Keyboard shortcuts", "Privacy", "What's new", "Troubleshooting"].map((s) => [`Help › ${s}`, async (p) => { await p.locator(".help-nav button.nav", { hasText: new RegExp(`^${s}$`) }).click(); }]),
  ["Report a bug", async (p) => { await p.keyboard.press("Escape"); await p.getByRole("button", { name: "Help", exact: true }).click(); await p.getByRole("menuitem", { name: "Report a Bug…" }).click(); }],
  ["Palette", async (p) => { await p.keyboard.press("Escape"); await p.keyboard.press("Meta+k"); }],
  ["First run 1", async (p) => { await p.goto("/?setup&nomic&noax"); await wait(p, 2600); }],
  ["First run 2", async (p) => { await p.getByRole("button", { name: "Get started" }).click(); }],
  ["First run 2, Accessibility", async (p) => { await p.locator(".o-perm").nth(1).getByRole("button", { name: "Allow" }).click(); }],
  ["First run 3", async (p) => { await p.getByRole("button", { name: "Not now" }).click(); await wait(p, 6000); }],
  ["Live meeting", async (p) => { await p.goto("/?live"); }],
  ["Recording a note", async (p) => { await p.goto("/"); await p.locator(".top .cluster button.primary").click(); await wait(p, 1200); }],
  ["Home, first day", async (p) => { await p.goto("/?empty"); }],
  ["Notes, empty", async (p) => { await nav(p, "Notes"); }],
  ["History, empty", async (p) => { await nav(p, "History"); }],
  ["Meetings, empty", async (p) => { await nav(p, "Meetings"); }],
  ["First meeting sheet", async (p) => { await p.getByRole("button", { name: "Record meeting" }).click(); }],
  ["Voice picker sheet", async (p) => { await p.goto("/?novoice"); await nav(p, "Notes"); await p.getByRole("button", { name: "Read aloud" }).first().click(); }],
  ["Call toast", async (p) => { await p.goto("/?call=Weekly%20sync"); await wait(p, 1200); }],
  ...[
    { state: "listening", level: 0.6, secs: 3, text: null },
    { state: "writing", level: 0, secs: 3, text: null },
    { state: "done", level: 0, secs: 3, text: null },
    { state: "faint", level: 0, secs: 1, text: "Didn't hear you. Check the mic in Settings → Dictation." },
    { state: "error", level: 0, secs: 0, text: "No microphone found. Connect one and try again." },
  ].map((s) => [`Pill, ${s.state}`, async (p) => {
    if (!p.url().endsWith("#pill")) await p.goto("/#pill");
    await p.waitForFunction(() => window.__TAURI_INTERNALS__);
    await p.evaluate((payload) => window.__TAURI_INTERNALS__.invoke("plugin:event|emit", { event: "pill", payload }), s);
  }]),
];
// `--shots <dir>` also saves a screenshot of every state, for design reviews.
const shotsAt = process.argv.indexOf("--shots");
const shots = shotsAt > 0 ? process.argv[shotsAt + 1] : null;
if (shots) (await import("node:fs")).mkdirSync(shots, { recursive: true });
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

const browser = await chromium.launch({ channel: "chrome" });
const report = [];
for (const [w, h] of [[960, 640], [1280, 820]]) {
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ baseURL: "http://localhost:1420", viewport: { width: w, height: h }, colorScheme: scheme });
    const page = await ctx.newPage();
    for (const [i, [name, go]] of STATES.entries()) {
      try {
        await go(page);
        await wait(page);
        for (const issue of await check(page)) report.push(`${w}x${h} ${scheme} · ${name} · ${issue}`);
        if (shots) await page.screenshot({ path: `${shots}/${w}-${scheme}-${String(i).padStart(2, "0")}-${slug(name)}.jpg`, type: "jpeg", quality: 82 });
      } catch (e) {
        report.push(`${w}x${h} ${scheme} · ${name} · COULDN'T GET THERE: ${String(e.message).split("\n")[0].slice(0, 120)}`);
      }
    }
    await ctx.close();
  }
}
await browser.close();
// The same problem in several sizes and themes is one problem.
const grouped = new Map();
for (const line of report) {
  const [where, ...rest] = line.split(" · ");
  const key = rest.join(" · ");
  grouped.set(key, [...(grouped.get(key) ?? []), where]);
}
for (const [k, v] of grouped) console.log(`${k}  [${v.length}: ${[...new Set(v)].join(", ")}]`);
console.log(`${grouped.size} distinct issues`);
