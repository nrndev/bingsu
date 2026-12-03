// Run with `npm test`. The webview's limits (docs/SECURITY.md): what the page may load and run, and
// which plugin calls it may make. If any of these fail, a bug in the page could reach further.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const conf = JSON.parse(read("../src-tauri/tauri.conf.json"));
const cap = JSON.parse(read("../src-tauri/capabilities/default.json"));
const ids: string[] = cap.permissions.map((p: string | { identifier: string }) => (typeof p === "string" ? p : p.identifier));

test("the CSP runs only the app's own scripts and blocks plugins, <base> and forms", () => {
  const csp: string = conf.app.security.csp;
  const rule = (name: string) => csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(`${name} `)) ?? "";
  assert.equal(rule("default-src"), "default-src 'self'");
  assert.equal(rule("script-src"), "", "scripts fall back to default-src 'self': no inline, no eval");
  assert.doesNotMatch(csp, /unsafe-eval|https?:\/\/(?!asset\.localhost|ipc\.localhost)/, "no eval and no remote hosts");
  for (const r of ["object-src 'none'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(r), r);
});

test("audio files are the only things the page can load from disk", () => {
  assert.deepEqual(conf.app.security.assetProtocol.scope, ["$APPLOCALDATA/notes/**", "$APPLOCALDATA/dictations/**", "$APPLOCALDATA/meetings/**"]);
});

test("the page can't open a store at a path of its choosing", () => {
  // store:allow-load takes any path, so with it a bad page could write JSON into ~/.zshenv.
  assert.ok(!ids.includes("store:default") && !ids.includes("store:allow-load"));
  assert.ok(ids.includes("store:allow-get-store"));
  assert.match(read("../src/prefs.ts"), /getStore\("settings\.json"\)/);
  assert.doesNotMatch(read("../src/prefs.ts"), /\bload\(/);
});

test("Show in Finder opens the two folders only, never a file inside them", () => {
  const open = cap.permissions.find((p: { identifier?: string }) => p.identifier === "opener:allow-open-path");
  assert.deepEqual(open.allow.map((a: { path: string }) => a.path), ["$APPLOCALDATA", "$APPLOG"]);
  const urls = cap.permissions.find((p: { identifier?: string }) => p.identifier === "opener:allow-open-url");
  // Only the OS's own settings pages (macOS's, and Windows's privacy and notification pages), and
  // Report a Bug's new-issue page.
  assert.deepEqual(urls.allow.map((a: { url: string }) => a.url), ["x-apple.systempreferences:*", "ms-settings:*", "https://github.com/nrndev/bingsu/issues/new*"]);
  assert.ok(!ids.some((id) => /^(shell|fs|http):/.test(id)), "no shell, file system or HTTP plugin");
});

test("downloads trust the Mac's own certificates and proxy, so company networks work (Yogurt #115)", () => {
  const cargo = readFileSync(new URL("../src-tauri/Cargo.toml", import.meta.url), "utf8");
  const reqwest = cargo.split("\n").find((l) => l.startsWith("reqwest"))!;
  for (const f of ["rustls-tls-native-roots", "rustls-tls-webpki-roots", "system-proxy"]) assert.ok(reqwest.includes(`"${f}"`), f);
  assert.ok(!reqwest.includes("native-tls"), "rustls only");
});
