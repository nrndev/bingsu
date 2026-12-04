// Run with `npm test` (Node's own test runner; no extra dependencies).
import { test } from "node:test";
import assert from "node:assert/strict";
import { follow, seekAll } from "../src/player.ts";

test("seeking moves both tracks together and stays inside the recording", () => {
  const me = { currentTime: 3 }, them = { currentTime: 3.05 };
  assert.equal(seekAll([me, them], 42.5, 600), 42.5);
  assert.deepEqual([me.currentTime, them.currentTime], [42.5, 42.5]);
  assert.equal(seekAll([me, them], 900, 600), 600);
  assert.equal(seekAll([me, them], -4, 600), 0);
  assert.deepEqual([me.currentTime, them.currentTime], [0, 0]);
});

test("a drifting track is pulled back to the first one", () => {
  const lead = { currentTime: 10 }, close = { currentTime: 10.1 }, far = { currentTime: 10.4 };
  follow(lead, [close, far]);
  assert.equal(close.currentTime, 10.1, "within 150 ms is left alone");
  assert.equal(far.currentTime, 10);
});
