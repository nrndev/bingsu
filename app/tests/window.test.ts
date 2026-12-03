// Run with `npm test`. The window has no native title bar, so dragging it needs Tauri's permission:
// without it, every drag on the title bar is silently refused and the window can't be moved.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

test("the main window may be dragged by its title bar", () => {
  const cap = JSON.parse(read("../src-tauri/capabilities/default.json"));
  assert.ok(cap.windows.includes("main"));
  assert.ok(cap.permissions.includes("core:window:allow-start-dragging"), "core:window:allow-start-dragging is granted");
});

test("the title bar is a drag region, and macOS's own title is hidden", () => {
  assert.match(read("../src/App.tsx"), /<header className="top" data-tauri-drag-region>/);
  const win = JSON.parse(read("../src-tauri/tauri.conf.json")).app.windows[0];
  assert.equal(win.titleBarStyle, "Overlay");
  assert.ok(win.minWidth >= 960 && win.minHeight >= 640, "the window can't shrink below 960 x 640");
});
