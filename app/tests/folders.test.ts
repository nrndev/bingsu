// Run with `npm test`. Folders (D36): names, emoji, the chip's label, and the icon picker's two guards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { chipLabel, cleanName, COLORS, EMOJI, firstEmoji, isEmoji, PICKER } from "../src/folderRules.ts";

const src = new URL("../src/", import.meta.url);
const kebab = (s: string) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/([A-Za-z])([0-9])/g, "$1-$2").toLowerCase();

test("the picker never offers an icon Bingsu uses for a page or feature", () => {
  // Every icon imported from ./icons anywhere in the app, outside the picker itself.
  const used = new Set<string>();
  for (const f of readdirSync(src).filter((f) => /\.tsx?$/.test(f))) {
    for (const m of readFileSync(new URL(f, src), "utf8").matchAll(/import \{([^}]+)\} from "\.\/icons"/g)) {
      for (const name of m[1].split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter((n) => n && !n.startsWith("type "))) used.add(kebab(name));
    }
  }
  assert.ok(used.size > 20, "found the app's icons");
  const clash = PICKER.filter((p) => used.has(p));
  assert.deepEqual(clash, [], `these picker icons already mean something in Bingsu: ${clash.join(", ")}`);
  assert.ok(!PICKER.includes("folder" as never), "the plain folder is None, not a choice");
  assert.equal(new Set(PICKER).size, 24);
});

test("Rust allows exactly the picker's icons", () => {
  const rs = readFileSync(new URL("../src-tauri/src/db.rs", import.meta.url), "utf8");
  const list = rs.match(/pub const PICKER: \[&str; \d+\] = \[([^\]]+)\]/)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
  assert.deepEqual(list, [...PICKER]);
});

test("Rust allows exactly the colors the sheet offers", () => {
  const rs = readFileSync(new URL("../src-tauri/src/db.rs", import.meta.url), "utf8");
  const list = rs.match(/pub const COLORS: \[&str; \d+\] = \[([^\]]+)\]/)![1].match(/"([^"]+)"/g)!.map((s) => s.slice(1, -1));
  assert.deepEqual(list, [...COLORS]);
});

test("names: trimmed, never blank, at most 60 characters, no direction tricks, no duplicates in any case", () => {
  const others = [{ id: 1, name: "Acme" }, { id: 2, name: "Ärzte" }];
  assert.deepEqual(cleanName("  Board  ", others), { name: "Board" });
  assert.deepEqual(cleanName("   ", others), { error: "Give the folder a name." });
  assert.deepEqual(cleanName("x".repeat(61), others), { error: "Keep folder names to 60 characters or fewer." });
  assert.deepEqual(cleanName("🚀".repeat(60), others), { name: "🚀".repeat(60) }, "60 emoji is 60 characters, like Rust counts");
  assert.deepEqual(cleanName("acme", others), { error: "You already have a folder called Acme." });
  assert.deepEqual(cleanName("ärzte", others), { error: "You already have a folder called Ärzte." });
  assert.deepEqual(cleanName("ACME", others, 1), { name: "ACME" }, "a folder can change its own case");
  assert.deepEqual(cleanName("\u202Egnp.exe", others), { name: "gnp.exe" });
  assert.deepEqual(cleanName("Café ☕ لندن", others), { name: "Café ☕ لندن" });
});

test("emoji stay whole, and text isn't an emoji", () => {
  for (const e of ["👩‍💻", "🇮🇳", "👍🏽", "❤️", "🏳️‍🌈"]) assert.equal(firstEmoji(e), e, e);
  assert.equal(firstEmoji("ab"), null);
  assert.equal(firstEmoji("1️⃣"), null, "keycaps carry a plain digit, which Rust refuses too");
  assert.equal(firstEmoji("a🚀b🎯"), "🚀", "the first emoji in what was typed");
  assert.equal(firstEmoji(""), null);
  assert.ok(isEmoji("🚀") && !isEmoji("briefcase") && !isEmoji(null));
  assert.equal(EMOJI.length, 48);
  assert.ok(EMOJI.every((e) => firstEmoji(e) === e), "each handy emoji is one emoji");
  assert.equal(new Set(EMOJI).size, 48);
});

test("the chip says where a meeting is filed", () => {
  assert.equal(chipLabel([]), "Add to folder");
  assert.equal(chipLabel(["Acme"]), "Acme");
  assert.equal(chipLabel(["Acme", "Hiring", "Board"]), "Acme + 2");
});

test("the main window leaves drag and drop to the page", () => {
  // Tauri's own file-drop handler swallows HTML5 drags in the WebView, so meetings couldn't be dropped
  // on folders. Bingsu takes no file drops, so it stays off. The UI tests run in Chrome and can't see this.
  const conf = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  assert.equal(conf.app.windows.find((w: { label: string }) => w.label === "main").dragDropEnabled, false);
});
