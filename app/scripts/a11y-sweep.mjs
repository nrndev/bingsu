// Accessibility sweep (npm run a11y-sweep, with `npm run dev` running): every page and sheet, light and
// dark. Reports controls with no name, text under 4.5:1 (3:1 when large), focus without a ring, and Tab
// leaving an open dialog.
import { chromium } from "@playwright/test";

const SKIP = [".snow", ".confetti", ".sr-only", ".ob-drag"];
async function check(page) {
  return page.evaluate((skip) => {
    const out = [];
    const desc = (el) => {
      const c = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
      return `${el.tagName.toLowerCase()}${c} "${(el.getAttribute("aria-label") || el.textContent || el.getAttribute("placeholder") || "").trim().slice(0, 30)}"`;
    };
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden],[inert]"); };
    // 1. Every control has a name a screen reader can say.
    const nameOf = (el) => {
      const by = el.getAttribute("aria-labelledby");
      if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
      if (el.getAttribute("aria-label")) return el.getAttribute("aria-label").trim();
      if (el.id && document.querySelector(`label[for="${el.id}"]`)) return "label";
      if (el.closest("label") && el.closest("label").textContent.trim()) return "label";
      if (el.title) return el.title;
      const text = (el.textContent || "").trim();
      if (text) return text;
      if (el.querySelector("img[alt], [role=img][aria-label]")) return "img";
      return "";
    };
    for (const el of document.querySelectorAll("button, a[href], input, textarea, select, [role=switch], [role=radio], [role=tab], [role=menuitem], [role=checkbox]")) {
      if (!shown(el) || skip.some((s) => el.closest(s)) || el.type === "hidden") continue;
      if (!nameOf(el)) out.push(`no name: ${desc(el)}`);
    }
    // 2. Text contrast against what's behind it (solid backgrounds only).
    // color-mix() computes to color(srgb r g b / a) with channels in 0–1; rgb() is 0–255.
    const rgb = (c) => { const m = c.match(/[\d.]+/g)?.map(Number); return m && c.startsWith("color(srgb") ? [...m.slice(0, 3).map((v) => v * 255), ...m.slice(3)] : m ?? null; };
    const lum = ([r, g, b]) => [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
    const bgOf = (el) => { for (let p = el; p; p = p.parentElement) { const c = rgb(getComputedStyle(p).backgroundColor); if (c && (c[3] ?? 1) > 0.9) return c; } return [255, 255, 255]; };
    for (const el of document.querySelectorAll("body *")) {
      if (!shown(el) || skip.some((s) => el.closest(s)) || el.closest("svg, .mascot, [aria-hidden=true]")) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) continue;
      const cs = getComputedStyle(el);
      if (cs.backgroundImage !== "none") continue;
      const fg = rgb(cs.color), bg = bgOf(el);
      if (!fg || (fg[3] ?? 1) < 0.9) continue;
      const [x, y] = [lum(fg), lum(bg)].sort((a, b) => b - a), ratio = (x + 0.05) / (y + 0.05);
      const big = parseFloat(cs.fontSize) >= 18.66 || (parseFloat(cs.fontSize) >= 14 && Number(cs.fontWeight) >= 600);
      const disabled = el.closest(":disabled, [aria-disabled=true]");
      if (!disabled && ratio < (big ? 3 : 4.5)) out.push(`contrast ${ratio.toFixed(2)}: ${desc(el)} (${cs.color} on rgb(${bg.slice(0, 3).join(",")}))`);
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
];

const browser = await chromium.launch({ channel: "chrome" });
const report = [];
for (const [w, h] of [[1100, 720]]) {
  for (const scheme of ["light", "dark"]) {
    const ctx = await browser.newContext({ baseURL: "http://localhost:1420", viewport: { width: w, height: h }, colorScheme: scheme });
    const page = await ctx.newPage();
    for (const [name, go] of STATES) {
      try {
        await go(page);
        await wait(page);
        for (const issue of await check(page)) report.push(`${w}x${h} ${scheme} · ${name} · ${issue}`);
        if (await page.locator(".dialog:visible, [role=dialog]:visible").count()) {
          for (let k = 0; k < 40; k++) await page.keyboard.press("Tab");
          const inside = await page.evaluate(() => !!document.activeElement?.closest(".dialog, [role=dialog]"));
          if (!inside) report.push(`${w}x${h} ${scheme} · ${name} · Tab leaves the open dialog`);
        }
        const ring = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return "none-focused";
          // Focus from a mouse click shows no ring by design; only keyboard (:focus-visible) focus needs one.
          if (!el.matches(":focus-visible")) return "ok";
          const cs = getComputedStyle(el);
          if ((cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== "none") return "ok";
          // Or a wrapper rings itself while focus is inside it (.x:focus-within, .x:has(:focus-visible)).
          const all = (rules) => [...rules].flatMap((r) => [r, ...(r.cssRules ? all(r.cssRules) : [])]);
          const rings = (st) => ["outline", "box-shadow", "border-color"].some((k) => { const v = st.getPropertyValue(k).trim(); return v && !/\bnone\b|^(0(px)?|transparent)$/.test(v); });
          const sels = [...document.styleSheets].flatMap((s) => { try { return all(s.cssRules); } catch { return []; } })
            .filter((r) => r.selectorText && rings(r.style)).flatMap((r) => r.selectorText.split(",").filter((s) => s.includes(":focus")));
          for (let p = el.parentElement; p; p = p.parentElement) if (sels.some((s) => { try { return p.matches(s); } catch { return false; } })) return "ok";
          return "no ring: " + el.tagName + "." + el.className;
        });
        if (ring.startsWith("no ring")) report.push(`${w}x${h} ${scheme} · ${name} · ${ring}`);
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
