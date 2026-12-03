// P5.11: ⌘K opens a palette that finds every action, page, setting and model, and (D39) what you said:
// meetings, notes and dictations, so there's one place to find things. ⌘/ lists all shortcuts.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Search } from "./icons";
import { MAC, keys as osKeys } from "./platform";

export type Command = { group: string; title: string; keys?: string; run: () => void };

export const SHORTCUTS: [string, [string, string][]][] = ([
  ["Record", [
    ["Dictate anywhere (hold)", MAC ? "⌘B" : "Ctrl+Shift+Space"],
    ["Record note, or stop", "⌘R"],
    ["Record meeting", "⇧⌘N"],
    ["Stop recording or reading", "Esc"],
    ["New note", "⌘N"],
  ]],
  ["Go to", [
    ["Home", "⌘1"],
    ["Notes", "⌘2"],
    ["Meetings", "⌘3"],
    ["History", "⌘4"],
    ["Ask about your meetings", "⌘J"],
    ["Back, Forward", "⌘[ ⌘]"],
    ["Settings", "⌘,"],
    ["Help", "⌘?"],
  ]],
  ["Find", [
    ["Search everything", "⌘K"],
    ["Search in a folder", "⌘F"],
    ["This list", "⌘/"],
  ]],
] as [string, [string, string][]][]).map(([group, rows]) => [group, rows.map(([what, k]) => [what, osKeys(k)] as [string, string])]);

export function Palette({ commands, find, onClose }: { commands: Command[]; find?: (q: string) => Promise<Command[]>; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [hits, setHits] = useState<Command[]>([]);
  const list = useRef<HTMLUListElement>(null);
  const finder = useRef(find);
  finder.current = find;
  // What you said, from two letters on, a moment after you stop typing.
  useEffect(() => {
    const f = finder.current;
    if (!f || q.trim().length < 2) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => f(q.trim()).then((h) => { if (live) setHits(h); }).catch(() => {}), 150);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const found = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return [...commands.filter((c) => words.every((w) => `${c.group} ${c.title}`.toLowerCase().includes(w))), ...hits];
  }, [q, commands, hits]);
  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    const el = list.current?.children[sel] as HTMLElement | undefined;
    if (el && list.current) {
      // Scroll only the list (scrollIntoView would also scroll the page).
      const { offsetTop: top, offsetHeight: h } = el;
      if (top < list.current.scrollTop) list.current.scrollTop = top;
      else if (top + h > list.current.scrollTop + list.current.clientHeight) list.current.scrollTop = top + h - list.current.clientHeight;
    }
  }, [sel]);
  const run = (c?: Command) => { if (c) { onClose(); c.run(); } };
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <label className="pal-in">
          <Search size={16} aria-hidden />
          <input autoFocus value={q} placeholder="Search meetings, notes, pages and settings" aria-label="Search everything"
            role="combobox" aria-expanded="true" aria-controls="pal-list" aria-autocomplete="list" aria-activedescendant={found.length ? `pal-${sel}` : undefined}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(s + 1, found.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
              else if (e.key === "Enter") { e.preventDefault(); run(found[sel]); }
              else if (e.key === "Escape") { e.preventDefault(); onClose(); }
            }} />
        </label>
        <ul ref={list} id="pal-list" role="listbox" aria-label="Commands">
          {found.map((c, i) => (
            <li key={`${c.group}-${c.title}-${i}`} id={`pal-${i}`} role="option" aria-selected={i === sel} className={i === sel ? "on" : ""} onMouseEnter={() => setSel(i)} onClick={() => run(c)}>
              <span className="grp">{c.group}</span><span className="ttl">{c.title}</span>{c.keys && <span className="kbd">{osKeys(c.keys)}</span>}
            </li>
          ))}
          {!found.length && <li className="none">Nothing matches “{q}”.</li>}
        </ul>
      </div>
    </div>
  );
}

export function ShortcutSheet({ onClose }: { onClose: () => void }) {
  // A layout effect listens before the sheet is painted, so an Escape pressed straight away still closes it.
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette sheet" role="dialog" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Keyboard shortcuts</h3>
        <div className="keys-cols">
          {SHORTCUTS.map(([group, rows]) => (
            <section key={group}><h4>{group}</h4><dl>{rows.map(([what, keys]) => <div key={what}><dt>{what}</dt><dd><kbd>{keys}</kbd></dd></div>)}</dl></section>
          ))}
        </div>
      </div>
    </div>
  );
}
