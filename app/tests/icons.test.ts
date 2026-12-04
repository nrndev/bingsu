// Run with `npm test`. Every icon comes through src/icons, so each one animates where it can.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

test("no page imports lucide-react directly", () => {
  const dir = new URL("../src/", import.meta.url);
  const direct = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && readFileSync(new URL(f, dir), "utf8").includes('"lucide-react"'));
  assert.deepEqual(direct, []);
});
