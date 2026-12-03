// Run with `npm test`. Back and Forward walk the places you've been, like a browser.
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY, forget, forgetFolder, step, visit, type Place } from "../src/nav.ts";

const notes: Place = { page: "notes", meeting: null };
const meetings: Place = { page: "meetings", meeting: null };
const m7: Place = { page: "meeting", meeting: 7 };
const general: Place = { settings: "general", sub: null };

test("back and forward retrace your steps", () => {
  let t = visit(visit(EMPTY, notes, meetings), meetings, m7);
  const b1 = step(t, m7, "back")!;
  assert.deepEqual(b1.to, meetings);
  const b2 = step(b1.trail, meetings, "back")!;
  assert.deepEqual(b2.to, notes);
  assert.equal(step(b2.trail, notes, "back"), null, "nothing before the first place");
  const f1 = step(b2.trail, notes, "forward")!;
  assert.deepEqual(f1.to, meetings);
  t = f1.trail;
  assert.deepEqual(step(t, meetings, "forward")!.to, m7);
});

test("going somewhere new drops Forward", () => {
  const t = visit(visit(EMPTY, notes, meetings), meetings, m7);
  const back = step(t, m7, "back")!;
  const t2 = visit(back.trail, meetings, general);
  assert.equal(step(t2, general, "forward"), null);
  assert.deepEqual(step(t2, general, "back")!.to, meetings);
});

test("staying put isn't a step, and the trail stays short", () => {
  assert.deepEqual(visit(EMPTY, notes, { page: "notes", meeting: null }), EMPTY);
  let t = EMPTY;
  for (let i = 0; i < 80; i++) t = visit(t, { page: "meeting", meeting: i }, { page: "meeting", meeting: i + 1 });
  assert.equal(t.back.length, 50);
});

test("a meeting in the Trash leaves the trail", () => {
  const t = forget(visit(visit(EMPTY, m7, notes), notes, meetings), 7);
  assert.deepEqual(t.back, [notes]);
});

test("a deleted folder leaves the trail", () => {
  const acme: Place = { page: "folder", meeting: null, folder: 4 };
  const t = forgetFolder(visit(visit(EMPTY, notes, acme), acme, meetings), 4);
  assert.deepEqual(t.back, [notes]);
  assert.deepEqual(step(t, meetings, "back")!.to, notes);
});

test("Back skips the place you're already on", () => {
  // Notes → Meetings → meeting 7, which goes to the Trash and lands you on Meetings again.
  const t = forget(visit(visit(visit(EMPTY, notes, meetings), meetings, m7), m7, meetings), 7);
  assert.deepEqual(step(t, meetings, "back")!.to, notes);
  assert.equal(step({ back: [meetings], forward: [] }, meetings, "back"), null);
});
