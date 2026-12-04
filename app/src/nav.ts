// Back and Forward (D34): every place you've been, as in Finder and System Settings.
// A place is a page (with the meeting it shows) or a Settings section (with its sub-page).

export type Place =
  | { page: string; meeting: number | null; folder?: number | null }
  | { settings: string; sub: { key: string; title: string } | null }
  | { help: string };
export type Trail = { back: Place[]; forward: Place[] };

export const EMPTY: Trail = { back: [], forward: [] };
const LIMIT = 50;
export const same = (a: Place, b: Place) => JSON.stringify(a) === JSON.stringify(b);

/** You went somewhere new: where you were joins Back, and Forward is gone. */
export function visit(t: Trail, from: Place, to: Place): Trail {
  return same(from, to) ? t : { back: [...t.back, from].slice(-LIMIT), forward: [] };
}

/** One step back or forward from `here`, skipping where you already are (a meeting moved to the
 *  Trash can leave two of the same place side by side); null when there's nowhere to go. */
export function step(t: Trail, here: Place, dir: "back" | "forward"): { trail: Trail; to: Place } | null {
  const rest = [...(dir === "back" ? t.back : t.forward)];
  while (rest.length && same(rest.at(-1)!, here)) rest.pop();
  const to = rest.pop();
  if (!to) return null;
  const other = dir === "back" ? t.forward : t.back;
  const next = [...other, here];
  return { to, trail: dir === "back" ? { back: rest, forward: next } : { back: next, forward: rest } };
}

/** A folder was deleted: no step leads to its page any more. */
export function forgetFolder(t: Trail, folder: number): Trail {
  const keep = (p: Place) => !("page" in p && p.folder === folder);
  return { back: t.back.filter(keep), forward: t.forward.filter(keep) };
}

/** A meeting moved to the Trash: no step leads to it any more. */
export function forget(t: Trail, meeting: number): Trail {
  const keep = (p: Place) => !("page" in p && p.meeting === meeting);
  return { back: t.back.filter(keep), forward: t.forward.filter(keep) };
}
