// Home's numbers (D35), worked out in local time from the activity tally (numbers only, never text).
// Pure, so `npm test` checks them: tests/stats.test.ts.
import type { Activity, HomeStats } from "./api";

export const TYPING_WPM = 40;
export const WEEKS = 26;
const DAY = 86_400_000;

/** A local calendar day, "2026-11-20". */
export const dayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Local midnight `n` days after `d` (date arithmetic, so a clock change can't skip or repeat a day). */
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
/** Monday 00:00 of this week, local time. */
export const weekStart = (now: Date) => addDays(midnight(now), -((now.getDay() + 6) % 7)).getTime();

/** Words per minute while speaking; dictations under a second (or with no words) don't count. */
export function speed(events: Activity[]): number | null {
  const ok = events.filter((e) => e.secs >= 1 && e.words > 0);
  const secs = ok.reduce((a, e) => a + e.secs, 0);
  return secs ? Math.round((ok.reduce((a, e) => a + e.words, 0) / secs) * 60) : null;
}

/** Seconds saved compared with typing at 40 wpm; never negative. */
export const saved = (words: number, secs: number) => Math.max(0, (words / TYPING_WPM) * 60 - secs);

/** "5 h 12 min", "48 min", "Under a minute". */
export function duration(secs: number) {
  const m = Math.floor(secs / 60);
  if (m < 1) return "Under a minute";
  const h = Math.floor(m / 60);
  return h ? `${h} h ${m % 60} min` : `${m} min`;
}

/** Days in a row with a dictation, ending today, or yesterday while today is still young. */
export function streak(events: Activity[], now: Date) {
  const days = new Set(events.filter((e) => e.words > 0).map((e) => dayKey(e.at)));
  const today = midnight(now);
  const doneToday = days.has(dayKey(today.getTime()));
  let current = 0;
  for (let d = doneToday ? today : addDays(today, -1); days.has(dayKey(d.getTime())); d = addDays(d, -1)) current++;
  let longest = 0, run = 0;
  const sorted = [...days].sort();
  for (let i = 0; i < sorted.length; i++) {
    const prev = i ? sorted[i - 1].split("-").map(Number) : null;
    const next = prev ? dayKey(new Date(prev[0], prev[1] - 1, prev[2] + 1).getTime()) : null;
    run = next === sorted[i] ? run + 1 : 1;
    longest = Math.max(longest, run);
  }
  return { current, longest, doneToday };
}

/** 26 weeks of days, Monday first, shaded 0–4 by words against the busiest day. Future days are null. */
export function heat(events: Activity[], now: Date) {
  const words = new Map<string, number>();
  for (const e of events) words.set(dayKey(e.at), (words.get(dayKey(e.at)) ?? 0) + e.words);
  const max = Math.max(0, ...words.values());
  const first = addDays(new Date(weekStart(now)), -(WEEKS - 1) * 7);
  const today = dayKey(now.getTime());
  return Array.from({ length: WEEKS }, (_, w) => Array.from({ length: 7 }, (_, d) => {
    const day = addDays(first, w * 7 + d);
    if (day.getTime() > now.getTime()) return null;
    const n = words.get(dayKey(day.getTime())) ?? 0;
    return { day: day.getTime(), words: n, level: n && max ? Math.max(1, Math.ceil((n / max) * 4)) : 0, today: dayKey(day.getTime()) === today };
  }));
}

/** The apps hotkey dictations went into over the last 30 days: the top five, then Other. */
export function apps(events: Activity[], now: Date, top = 5) {
  const since = now.getTime() - 30 * DAY;
  const by = new Map<string, number>();
  for (const e of events) if (e.kind === "dictation" && e.at >= since && e.words > 0) by.set(e.app?.trim() || "Other", (by.get(e.app?.trim() || "Other") ?? 0) + e.words);
  const ranked = [...by.entries()].filter(([n]) => n !== "Other").sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const other = (by.get("Other") ?? 0) + ranked.slice(top).reduce((a, [, w]) => a + w, 0);
  return [...ranked.slice(0, top), ...(other ? [["Other", other] as [string, number]] : [])].map(([name, words]) => ({ name, words }));
}

export function greeting(now: Date) {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

/** Everything Home shows. */
export function home(s: HomeStats, now: Date) {
  const week = s.events.filter((e) => e.at >= weekStart(now));
  const weekWords = week.reduce((a, e) => a + e.words, 0);
  const talk = s.meetings.me_ms + s.meetings.them_ms;
  return {
    empty: s.total.count === 0,
    words: s.total.words,
    weekWords,
    wpm: speed(s.events),
    saved: saved(s.total.words, s.total.secs),
    streak: streak(s.events, now),
    heat: heat(s.events, now),
    apps: apps(s.events, now),
    meetings: {
      count: s.meetings.count,
      secs: s.meetings.total_ms / 1000,
      week: s.meetings.starts.filter((t) => t >= weekStart(now)).length,
      you: talk ? Math.round((s.meetings.me_ms / talk) * 100) : null,
    },
  };
}
