// The Bingsu mascot, "Big eyes" (D31): the logo kit's art for seven moods, with the kit's motion
// (mascot.css). Click it and it giggles. The bingsu face switch (P5.12) swaps it for the plain
// one-colour mark, with no moods or motion.
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import kit from "./mascot.json";
import "./mascot.css";

export type Mood = "idle" | "listening" | "thinking" | "happy" | "sleepy" | "worried" | "giggle";

// The gradients every mood shares, once per window. Not display:none, or WebKit drops them.
if (!document.getElementById("bm-defs")) {
  document.body.insertAdjacentHTML("afterbegin", `<svg id="bm-defs" width="0" height="0" style="position:absolute" aria-hidden="true">${kit.defs}</svg>`);
}

/** Each mood declares its own clip paths; give them this instance's ids so two faces never share one. */
function localize(art: string, uid: string) {
  const ids = [...art.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
  return ids.reduce((a, id) => a.replaceAll(`"${id}"`, `"${id}${uid}"`).replaceAll(`#${id})`, `#${id}${uid})`), art);
}

function store<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    set(v: T) { value = v; listeners.forEach((f) => f()); },
    get: () => value,
    use: () => useSyncExternalStore((cb) => { listeners.add(cb); return () => { listeners.delete(cb); }; }, () => value),
  };
}

const face = store(true);
export const setFaceOn = face.set;

/** What Bingsu is doing right now, for the title bar: listening, writing, saved. Null is "Ready". */
export type Activity = { mood: Mood; word: string; giggle?: number } | null;
const activity = store<Activity>(null);
export const setActivity = activity.set;
export const useActivity = activity.use;
/** "Saved", with a giggle, for a moment. */
export function saved() {
  const a: Activity = { mood: "happy", word: "Saved", giggle: Date.now() };
  activity.set(a);
  setTimeout(() => { if (activity.get() === a) activity.set(null); }, 1600);
}

/** `giggle` makes it giggle each time the number changes; a click does the same. */
export function Mascot({ mood = "idle", label, giggle }: { mood?: Mood; label?: string; giggle?: number }) {
  const on = face.use();
  const uid = useId().replace(/\W/g, "");
  const [giggling, setGiggling] = useState(false);
  useEffect(() => {
    if (!giggling) return;
    const t = setTimeout(() => setGiggling(false), 1000);
    return () => clearTimeout(t);
  }, [giggling]);
  useEffect(() => { if (giggle) setGiggling(true); }, [giggle]);
  const shown = giggling ? "giggle" : mood;
  const art = useMemo(() => localize(kit.moods[shown], uid), [shown, uid]);

  if (!on) {
    return (
      <svg className="mascot plain" viewBox="0 0 64 64" role="img" aria-label={label ?? "Bingsu"} style={{ color: "var(--muted)" }}>
        <g fill="currentColor" dangerouslySetInnerHTML={{ __html: kit.mono }} />
      </svg>
    );
  }
  return (
    <svg
      className={`mascot m-${shown}${giggling ? " giggle" : ""}`}
      viewBox="0 0 256 256"
      role="img"
      aria-label={label ?? `Bingsu, ${mood}`}
      onClick={() => setGiggling(true)}
      dangerouslySetInnerHTML={{ __html: art }}
    />
  );
}
