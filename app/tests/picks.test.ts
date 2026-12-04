// Run with `npm test`. The first run's recommendation must hear every language you chose (P10.7).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { KINDS, pickFor } from "../src/picks.ts";

const catalog = JSON.parse(readFileSync(new URL("../src-tauri/catalog.json", import.meta.url), "utf8"));
const hears = (id: string, langs: string[]) => langs.every((l) => catalog.models.find((m: { id: string }) => m.id === id)?.languages.includes(l));

test("one language keeps its own picks", () => {
  assert.equal(pickFor(catalog, ["en"]).recommended, catalog.picks.en.recommended);
});

test("every pick hears every chosen language", () => {
  for (const langs of [["en", "hi"], ["hi", "en"], ["en", "ta", "hi"], ["fr", "de"], ["en", "ja"]]) {
    const picks = pickFor(catalog, langs);
    for (const kind of KINDS) assert.ok(hears(picks[kind], langs), `${kind} ${picks[kind]} for ${langs}`);
  }
});

test("English and Hindi no longer get English-only models", () => {
  const picks = pickFor(catalog, ["en", "hi"]);
  assert.notEqual(picks.recommended, catalog.picks.en.recommended);
});
