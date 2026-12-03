#!/usr/bin/env node
// P2.1: builds src-tauri/catalog.json from sherpa-onnx's GitHub releases and catalog/meta.json.
// Run it by hand when you want newer models: `node scripts/sync-catalog.mjs`. The app never
// fetches the catalog; new models arrive with app updates.
// Uses the GitHub API (set GITHUB_TOKEN to avoid the 60-requests-an-hour limit).
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const meta = JSON.parse(readFileSync(join(root, "catalog/meta.json"), "utf8"));
const BASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

async function assets(tag) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "bingsu-catalog-sync" };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/k2-fsa/sherpa-onnx/releases/tags/${tag}`, { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${tag}`);
  const release = await res.json();
  // The first page lists 30 assets; the release object itself carries all of them.
  return new Map(release.assets.map((a) => [a.name, a]));
}

const releases = { speech: await assets("asr-models"), voice: await assets("tts-models") };
const tags = { speech: "asr-models", voice: "tts-models" };
const out = [];
const missing = [];
for (const role of ["speech", "voice"]) {
  for (const m of meta[role]) {
    const a = releases[role].get(m.asset);
    if (!a) { missing.push(m.asset); continue; }
    const { asset, ...rest } = m;
    out.push({
      ...rest,
      url: `${BASE}/${tags[role]}/${asset}`,
      archive_dir: asset.replace(/\.tar\.bz2$/, ""),
      bytes: a.size,
      // Older release assets have no digest; those are checked by exact size instead.
      sha256: a.digest?.startsWith("sha256:") ? a.digest.slice(7) : null,
      voices: m.voices ?? [],
      extras: m.extras ?? [],
      copy: m.copy ?? [],
      has_speed: m.has_speed ?? false,
      note: m.note ?? null,
    });
  }
}
// Entries pinned by hand (the llama.cpp engine and the notes models): sizes and SHA-256 are in meta.json.
for (const f of meta.fixed ?? []) {
  out.push({ voices: [], extras: [], copy: [], has_speed: false, note: null, ...f });
}
if (missing.length) {
  console.error(`Not in the releases (fix catalog/meta.json):\n  ${missing.join("\n  ")}`);
  process.exit(1);
}
const catalog = { synced: new Date().toISOString().slice(0, 10), models: out, picks: meta.picks };
writeFileSync(join(root, "src-tauri/catalog.json"), JSON.stringify(catalog, null, 1) + "\n");
const unverified = out.filter((m) => !m.sha256).map((m) => m.id);
console.log(`Wrote ${out.length} models. Size-checked only (no digest on GitHub): ${unverified.join(", ") || "none"}`);
