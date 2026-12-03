// Run with `npm test`. Home's numbers (D35): local days, streaks across clock changes, no dividing by zero.
import { test } from "node:test";
import assert from "node:assert/strict";
import { apps, dayKey, duration, heat, home, saved, speed, streak, weekStart } from "../src/stats.ts";
import type { Activity, HomeStats } from "../src/api.ts";

const at = (y: number, m: number, d: number, h = 10) => new Date(y, m - 1, d, h).getTime();
const ev = (t: number, words = 60, secs = 24, app: string | null = "Slack", kind = "dictation"): Activity => ({ at: t, words, secs, app, kind });
const NOW = new Date(2026, 10, 20, 15); // Friday 20 Nov 2026, 3 PM

test("speaking speed ignores dictations under a second and has no answer without any", () => {
  assert.equal(speed([ev(1, 60, 24), ev(2, 30, 0.4)]), 150);
  assert.equal(speed([ev(1, 5, 0.5)]), null);
  assert.equal(speed([]), null);
  assert.equal(speed([ev(1, 0, 10)]), null, "silence isn't speech");
});

test("time saved is never negative, and reads plainly", () => {
  assert.equal(saved(400, 120), 480); // 10 min of typing, 2 min of talking
  assert.equal(saved(10, 600), 0);
  assert.equal(duration(30), "Under a minute");
  assert.equal(duration(48 * 60), "48 min");
  assert.equal(duration(5 * 3600 + 12 * 60), "5 h 12 min");
});

test("a streak counts back from today, or from yesterday while today is still free", () => {
  const days = (n: number, from = 20) => Array.from({ length: n }, (_, i) => ev(at(2026, 11, from - i)));
  assert.deepEqual(streak(days(14), NOW), { current: 14, longest: 14, doneToday: true });
  assert.deepEqual(streak(days(3, 19), NOW), { current: 3, longest: 3, doneToday: false });
  assert.equal(streak(days(3, 18), NOW).current, 0, "a missed day ends it");
  const gap = [...days(2), ...days(5, 15)];
  assert.deepEqual(streak(gap, NOW), { current: 2, longest: 5, doneToday: true });
  assert.equal(streak([ev(at(2026, 11, 20), 0)], NOW).current, 0, "no words, no day");
});

test("a streak survives a clock change (local days, not 24-hour steps)", () => {
  // Europe and the US change clocks in March and late October/early November.
  const across = [at(2026, 3, 28, 23), at(2026, 3, 29, 1), at(2026, 3, 30, 9), at(2026, 3, 31, 9)].map((t) => ev(t));
  assert.equal(streak(across, new Date(2026, 2, 31, 12)).current, 4);
  assert.equal(new Set(across.map((e) => dayKey(e.at))).size, 4);
});

test("the calendar is 26 Monday-first weeks ending this week, shaded against the busiest day", () => {
  const h = heat([ev(at(2026, 11, 20), 400), ev(at(2026, 11, 19), 100), ev(at(2026, 11, 2), 1)], NOW);
  assert.equal(h.length, 26);
  assert.ok(h.every((w) => w.length === 7));
  const last = h[25];
  assert.equal(new Date(last[0]!.day).getDay(), 1, "weeks start on Monday");
  assert.equal(last[4]!.today, true, "Friday is today");
  assert.equal(last[4]!.level, 4);
  assert.equal(last[3]!.level, 1);
  assert.equal(last[5], null, "the future is blank");
  assert.equal(h.flat().filter((d) => d && d.level).length, 3);
  assert.equal(h[23][0]!.level, 1, "even one word shows");
});

test("where you dictate: the top five apps, then Other, from the last 30 days of hotkey dictations", () => {
  const list = ["Slack", "Mail", "Notes", "Cursor", "Messages", "Safari"].map((a, i) => ev(at(2026, 11, 18), 100 - i * 10, 30, a));
  const out = apps([...list, ev(at(2026, 11, 18), 7, 3, null), ev(at(2026, 11, 18), 500, 60, "Slack", "note"), ev(at(2026, 9, 1), 900, 60, "Mail")], NOW);
  assert.deepEqual(out.map((a) => a.name), ["Slack", "Mail", "Notes", "Cursor", "Messages", "Other"]);
  assert.equal(out[0].words, 100, "notes made on the Notes page aren't an app");
  assert.equal(out.at(-1)!.words, 50 + 7, "Safari and the unknown app are Other");
});

test("Home: this week, totals and who talked", () => {
  const s: HomeStats = {
    events: [ev(at(2026, 11, 16)), ev(at(2026, 11, 20)), ev(at(2026, 11, 13))],
    total: { words: 12_480, secs: 3_000, count: 210 },
    meetings: { count: 3, total_ms: 5_400_000, me_ms: 420_000, them_ms: 580_000, starts: [at(2026, 11, 17), at(2026, 11, 20), at(2026, 11, 10)] },
  };
  const h = home(s, NOW);
  assert.equal(weekStart(NOW), at(2026, 11, 16, 0));
  assert.equal(h.weekWords, 120);
  assert.equal(h.words, 12_480);
  assert.equal(h.meetings.week, 2);
  assert.equal(h.meetings.you, 42);
  assert.equal(h.empty, false);
  assert.equal(home({ ...s, events: [], total: { words: 0, secs: 0, count: 0 }, meetings: { ...s.meetings, me_ms: 0, them_ms: 0 } }, NOW).meetings.you, null, "no talking, no split");
});
