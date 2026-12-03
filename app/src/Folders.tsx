// Folders (D36): "Your workspace" in the sidebar, a folder's page, the icon picker, filing a meeting
// from its page or by drag, and deleting a folder. Folders hold meetings only; a meeting can be in
// several. Rust enforces the rules (db.rs); src/folderRules.ts mirrors them so mistakes show at once.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api";
import { Apple, Car, ChevronDown, Clock, Ellipsis, FlagTriangleRight, Folder as FolderGlyph, FolderPlus, Hand, Lamp, PawPrint, Plus, Search as SearchIcon, Shapes, Smile, Volleyball } from "./icons";
import { PickerIcon } from "./icons/picker";
import { Mascot } from "./Mascot";
import { ConfirmSheet } from "./Sheets";
import { chipLabel, cleanName, COLORS, EMOJI, isEmoji, PICKER } from "./folderRules";
import { EMOJI_GROUPS } from "./emojiData";
import { useSetting } from "./prefs";
import { popup, usePageMenu, type MenuItem } from "./titlebar";
import { keys as osKeys } from "./platform";

export const MEETING_TYPE = "application/x-bingsu-meeting";
const FOLDER_TYPE = "application/x-bingsu-folder";
const plural = (n: number) => `${n} ${n === 1 ? "meeting" : "meetings"}`;
const words = (name: string) => name.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Every folder, current in every window (the folders-changed event). */
export function useFolders() {
  const [list, setList] = useState<api.Folder[]>([]);
  const refresh = useCallback(() => { api.folders().then(setList).catch(() => {}); }, []);
  useEffect(() => {
    refresh();
    const un = listen("folders-changed", refresh);
    return () => { un.then((f) => f()); };
  }, [refresh]);
  return list;
}

/** A folder's color as CSS: Finder's tag colors, drawn for light and dark (D38). */
export const ink = (color: string | null | undefined) => (color ? `var(--folder-${color})` : undefined);
/** The pale wash of a folder's color behind its big icon (emoji too). */
export const wash = (color: string | null | undefined) => (color ? { background: `color-mix(in srgb, var(--folder-${color}) 15%, var(--card))`, boxShadow: "none" } : undefined);

/** A folder's icon: its emoji, one of the 24 picker icons, or the plain folder, in its color. */
export function FolderIcon({ icon, color, className = "i" }: { icon: string | null; color?: string | null; className?: string }) {
  if (isEmoji(icon)) return <span className={`${className} emo`} aria-hidden>{icon}</span>;
  const style = color ? { color: ink(color) } : undefined;
  if (icon && (PICKER as readonly string[]).includes(icon)) return <span className="fi" style={style}><PickerIcon name={icon} className={className} /></span>;
  return <span className="fi" style={style}><FolderGlyph className={className} aria-hidden /></span>;
}

/** Start dragging a meeting row; a folder in the sidebar takes it (drop). */
export function dragMeeting(e: DragEvent, m: { id: number; title: string }) {
  e.dataTransfer.setData(MEETING_TYPE, String(m.id));
  e.dataTransfer.setData("text/plain", m.title);
  e.dataTransfer.effectAllowed = "copy";
  const ghost = Object.assign(document.createElement("div"), { className: "drag-ghost", textContent: m.title });
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, 14, 14);
  setTimeout(() => ghost.remove(), 0);
}

/** The small tags on a meeting row: the folders it's in, other than the one on screen. */
export function FolderTags({ ids, folders, except }: { ids?: number[]; folders: api.Folder[]; except?: number }) {
  const shown = folders.filter((f) => f.id !== except && ids?.includes(f.id));
  // Always a cell, so rows keep their columns whether or not they're filed.
  return <span className="ftags">{shown.map((f) => <span key={f.id} className="ftag"><FolderIcon icon={f.icon} color={f.color} />{f.name}</span>)}</span>;
}

/** The folder's name as its page title, being edited: Enter or clicking away saves, Esc keeps the old one. */
function NameField({ initial, folders, self, onDone }: { initial: string; folders: api.Folder[]; self: number; onDone: () => void }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const save = async () => {
    if (done.current) return;
    const r = cleanName(value, folders, self);
    if ("error" in r) { setError(r.error); return; }
    done.current = true;
    if (r.name === initial) { onDone(); return; }
    try { await api.renameFolder(self, r.name); onDone(); } catch (e) { done.current = false; setError(api.message(e)); }
  };
  return (
    <div className="nm ttl-name">
      <span className={`nm-in${error ? " bad" : ""}`}>
        <input ref={ref} value={value} aria-label="Folder name" aria-invalid={!!error} aria-describedby={error ? "nm-err" : undefined} spellCheck={false}
          onChange={(e) => { setValue(e.target.value); setError(null); }}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); save(); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done.current = true; onDone(); }
          }}
          onBlur={() => { if (!value.trim()) { done.current = true; onDone(); } else if (!error) save(); }} />
      </span>
      {error && <p className="nm-err" id="nm-err" role="alert">{error}</p>}
    </div>
  );
}

const COLOR_NAMES: Record<string, string> = { default: "Default", red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple", grey: "Grey" };

/** Finder's tag colors, and Default. */
function ColorRow({ value, onChange }: { value: string | null; onChange: (c: string | null) => void }) {
  return (
    <div className="fs-colors" role="radiogroup" aria-label="Color">
      {["default", ...COLORS].map((c) => (
        <button key={c} type="button" role="radio" data-color={c} aria-checked={(value ?? "default") === c} aria-label={COLOR_NAMES[c]} title={COLOR_NAMES[c]}
          style={c === "default" ? undefined : { "--swatch": ink(c) } as CSSProperties} onClick={() => onChange(c === "default" ? null : c)}><span /></button>
      ))}
    </div>
  );
}

/** Icons (the plain folder first) or every emoji, in two tabs of the same height. */
function IconChoices({ value, onChange }: { value: string | null; onChange: (icon: string | null) => void }) {
  const [tab, setTab] = useState<"icons" | "emoji">(isEmoji(value) ? "emoji" : "icons");
  return (
    <div className="fs-choices">
      <div className="seg ptabs" role="tablist" aria-label="Icon">
        <button type="button" role="tab" aria-selected={tab === "icons"} onClick={() => setTab("icons")}>Icons</button>
        <button type="button" role="tab" aria-selected={tab === "emoji"} onClick={() => setTab("emoji")}>Emoji</button>
      </div>
      {tab === "icons" ? (
        <div className="fs-panel" role="tabpanel" aria-label="Icons">
          <div className="fs-grid icons">
            <button type="button" aria-label="Plain folder" title="Plain folder" aria-pressed={!value} onClick={() => onChange(null)}><FolderGlyph className="i" aria-hidden /></button>
            {PICKER.map((name) => <button key={name} type="button" aria-label={words(name)} title={words(name)} aria-pressed={value === name} onClick={() => onChange(name)}><PickerIcon name={name} /></button>)}
          </div>
        </div>
      ) : <EmojiPicker value={value} onChange={onChange} />}
    </div>
  );
}

/** Every emoji in Unicode 15.0, without skin tones (src/emojiData.ts), as "<emoji> <name>" lines. */
const GROUPS = EMOJI_GROUPS.map(([g, lines]) => [g, lines.split("\n").map((l) => [l.slice(0, l.indexOf(" ")), l.slice(l.indexOf(" ") + 1)] as const)] as const);
const NAME_OF = new Map<string, string>(GROUPS.flatMap(([, list]) => list));
const CATS: [string, typeof Clock, string][] = [["top", Clock, "Recently used and suggested"], ["Smileys & Emotion", Smile, "Smileys & Emotion"], ["People & Body", Hand, "People & Body"],
  ["Animals & Nature", PawPrint, "Animals & Nature"], ["Food & Drink", Apple, "Food & Drink"], ["Travel & Places", Car, "Travel & Places"], ["Activities", Volleyball, "Activities"],
  ["Objects", Lamp, "Objects"], ["Symbols", Shapes, "Symbols"], ["Flags", FlagTriangleRight, "Flags"]];

/** The Emoji tab: search by name, Recently Used and Suggested first, then Unicode's groups; the bar jumps. */
function EmojiPicker({ value, onChange }: { value: string | null; onChange: (icon: string | null) => void }) {
  const [q, setQ] = useState("");
  const [recent, setRecent] = useSetting<string[]>("recent_emoji", []);
  const [at, setAt] = useState("top");
  const scroll = useRef<HTMLDivElement>(null);
  const pick = (e: string) => { onChange(e); setRecent([e, ...recent.filter((x) => x !== e)].slice(0, 16)); };
  const ws = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // Every word must start a word of the emoji's Unicode name: "red he" finds the red heart.
  const hits = ws.length ? GROUPS.flatMap(([, list]) => list).filter(([, n]) => { const parts = n.toLowerCase().split(/[^a-z0-9]+/); return ws.every((w) => parts.some((p) => p.startsWith(w))); }) : null;
  const cell = ([e, n]: readonly [string, string]) => <button key={e} type="button" aria-label={n} title={n} aria-pressed={value === e} onClick={() => pick(e)}>{e}</button>;
  const named = (list: readonly string[]) => list.map((e) => [e, NAME_OF.get(e) ?? e] as const);
  const sections: [string, string, readonly (readonly [string, string])[]][] = [
    ...(recent.length ? [["top", "Recently Used", named(recent)] as [string, string, readonly (readonly [string, string])[]]] : []),
    [recent.length ? "suggested" : "top", "Suggested", named(EMOJI.slice(0, 24))],
    ...GROUPS.map(([g, list]) => [g, g, list] as [string, string, readonly (readonly [string, string])[]]),
  ];
  const spy = () => {
    const box = scroll.current;
    if (!box) return;
    let cur = "top";
    for (const s of box.querySelectorAll<HTMLElement>(".ep-sec[data-g]")) if (s.offsetTop - box.offsetTop <= box.scrollTop + 8 && CATS.some(([g]) => g === s.dataset.g)) cur = s.dataset.g!;
    setAt(cur);
  };
  const jump = (g: string) => {
    const box = scroll.current, s = box?.querySelector<HTMLElement>(`.ep-sec[data-g="${CSS.escape(g)}"]`);
    if (box && s) { box.scrollTop = s.offsetTop - box.offsetTop; setAt(g); }
  };
  return (
    <div className="fs-panel ep" role="tabpanel" aria-label="Emoji">
      <label className="field ep-search">
        <SearchIcon className="i" aria-hidden />
        <input value={q} placeholder="Search emoji" aria-label="Search emoji" spellCheck={false} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); } }} />
      </label>
      <div className="ep-scroll" ref={scroll} onScroll={spy}>
        {hits ? (hits.length
          ? <section className="ep-sec"><h4>Results</h4><div className="fs-grid emoji">{hits.slice(0, 400).map(cell)}</div></section>
          : <p className="ep-empty">No emoji match “{q.trim()}”.</p>)
          : sections.map(([id, title, list]) => <section key={id} className="ep-sec" data-g={id}><h4>{title}</h4><div className="fs-grid emoji">{list.map(cell)}</div></section>)}
      </div>
      {!hits && (
        <div className="ep-cats" role="toolbar" aria-label="Emoji groups">
          {CATS.map(([g, Icon, label]) => <button key={g} type="button" aria-label={label} title={label} aria-current={at === g} onClick={() => jump(g)}><Icon className="i" aria-hidden /></button>)}
        </div>
      )}
    </div>
  );
}

export type Sheet = { mode: "new"; meeting?: { id: number; title: string } } | { mode: "rename" | "icon"; folder: api.Folder };

/** One sheet for a new folder (name and icon), renaming one, and changing its icon. Return saves, Esc cancels. */
export function FolderSheet({ sheet, folders, onDone }: { sheet: Sheet; folders: api.Folder[]; onDone: (made?: api.Folder) => void }) {
  const folder = sheet.mode === "new" ? null : sheet.folder;
  const [name, setName] = useState(folder?.name ?? "");
  const [icon, setIcon] = useState<string | null>(folder?.icon ?? null);
  const [color, setColor] = useState<string | null>(folder?.color ?? null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const naming = sheet.mode !== "icon";
  const checked = cleanName(name, folders, folder?.id ?? null);
  // The rules show as you type; a blank name just leaves the button off.
  const problem = naming && name.trim() && "error" in checked ? checked.error : null;
  const ready = !busy && (!naming || (!!name.trim() && !problem));
  const [title, action] = { new: ["New folder", "Create folder"], rename: ["Rename folder", "Rename"], icon: ["Change icon", "Save"] }[sheet.mode];
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    try {
      const clean = "name" in checked ? checked.name : name;
      if (sheet.mode === "new") return onDone(await api.createFolder(clean, icon, color, sheet.meeting?.id ?? null));
      if (sheet.mode === "rename" && clean !== folder!.name) await api.renameFolder(folder!.id, clean);
      if (sheet.mode === "icon" && (icon !== folder!.icon || color !== (folder!.color ?? null))) await api.setFolderIcon(folder!.id, icon, color);
      onDone();
    } catch (e) { setFailed(api.message(e)); setBusy(false); }
  };
  const error = problem ?? failed;
  return (
    <div className="scrim" onMouseDown={() => onDone()}>
      <form className="dialog fsheet" role="dialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()} style={{ "--folder-ink": ink(color) ?? "var(--ink)" } as CSSProperties}
        onSubmit={(e) => { e.preventDefault(); save(); }}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onDone(); }
          // Return is the default button, as on a Mac sheet; Space picks the focused icon.
          else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "BUTTON") { e.preventDefault(); save(); }
        }}>
        <div className="sheet-head">
          <span className="fs-tile" style={wash(color)}><FolderIcon icon={icon} color={color} /></span>
          <div><h3>{title}</h3>{sheet.mode === "new" ? <p>{sheet.meeting ? `"${sheet.meeting.title}" goes in it. ` : ""}A meeting can be in more than one folder.</p> : <p>{folder!.name}</p>}</div>
        </div>
        {naming ? (
          <label className={`field fs-name${error ? " bad" : ""}`}>
            <FolderIcon icon={icon} color={color} />
            <input value={name} placeholder="Folder name" aria-label="Folder name" aria-invalid={!!error} aria-describedby={error ? "fs-err" : undefined} spellCheck={false} autoFocus
              onFocus={(e) => e.currentTarget.select()} onChange={(e) => { setName(e.target.value); setFailed(null); }} />
          </label>
        ) : (
          null
        )}
        {error && <p className="nm-err" id="fs-err" role="alert">{error}</p>}
        {sheet.mode !== "rename" && <ColorRow value={color} onChange={setColor} />}
        {sheet.mode !== "rename" && <IconChoices value={icon} onChange={setIcon} />}
        <div className="acts">
          <button type="button" className="btn outline" onClick={() => onDone()}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!ready} autoFocus={!naming}>{action}</button>
        </div>
      </form>
    </div>
  );
}

/** Deleting a folder: an empty one goes at once with Undo; otherwise it asks first. */
export function useFolderDelete(onGone: (id: number) => void) {
  const [asking, setAsking] = useState<api.Folder | null>(null);
  const [undo, setUndo] = useState<api.Folder | null>(null);
  useEffect(() => { if (!undo) return; const t = setTimeout(() => setUndo(null), 5000); return () => clearTimeout(t); }, [undo]);
  const remove = async (f: api.Folder) => { await api.deleteFolder(f.id); onGone(f.id); };
  const ask = (f: api.Folder) => { if (f.count) setAsking(f); else remove(f).then(() => setUndo(f)); };
  const ui: ReactNode = (
    <>
      {asking && (
        <ConfirmSheet title={`Delete the folder “${asking.name}”?`} body={`Its ${plural(asking.count)} stay in Meetings, and in any other folders they're in.`} action="Delete folder"
          onCancel={() => setAsking(null)} onConfirm={() => { const f = asking; setAsking(null); remove(f); }} />
      )}
      {undo && (
        <div className="toast" role="status">
          <span>Deleted the folder <b>{undo.name}</b>.</span>
          <button className="btn" type="button" onClick={async () => {
            const f = undo;
            setUndo(null);
            const back = await api.createFolder(f.name, f.icon);
            await api.moveFolder(back.id, f.position);
          }}>Undo</button>
        </div>
      )}
    </>
  );
  return { ask, ui };
}

/** "Your workspace": the folders in the sidebar. A folder's menu is on its ⋯ (on hover), a right-click, or the context-menu key. */
export function Workspace({ folders, current, collapsed, onOpen, onDelete }: {
  folders: api.Folder[]; current: number | null; collapsed: boolean; onOpen: (id: number) => void; onDelete: (f: api.Folder) => void;
}) {
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const rows = useRef(new Map<number, HTMLButtonElement>());

  const menu = (f: api.Folder, i: number) => {
    const r = rows.current.get(f.id)!.getBoundingClientRect();
    const items: MenuItem[] = [
      { text: "Rename…", run: () => setSheet({ mode: "rename", folder: f }) },
      { text: "Change Icon…", run: () => setSheet({ mode: "icon", folder: f }) },
      { text: "Move Up", enabled: i > 0, run: () => { api.moveFolder(f.id, i - 1); } },
      { text: "Move Down", enabled: i < folders.length - 1, run: () => { api.moveFolder(f.id, i + 1); } },
      "-",
      { text: "Delete Folder…", run: () => onDelete(f) },
    ];
    popup(items, { x: r.left + 12, y: r.bottom - 4 });
  };
  const over = (e: DragEvent, f: api.Folder) => {
    if (![MEETING_TYPE, FOLDER_TYPE].some((t) => e.dataTransfer.types.includes(t))) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = e.dataTransfer.types.includes(FOLDER_TYPE) ? "move" : "copy";
    setDrop(f.id);
  };
  const dropped = (e: DragEvent, f: api.Folder, i: number) => {
    e.preventDefault();
    setDrop(null);
    const meeting = e.dataTransfer.getData(MEETING_TYPE), moved = e.dataTransfer.getData(FOLDER_TYPE);
    if (meeting) api.fileMeeting(Number(meeting), f.id, true).catch(() => {});
    else if (moved && Number(moved) !== f.id) api.moveFolder(Number(moved), i).catch(() => {});
  };
  return (
    <div className="ws" aria-label="Your workspace" role="group">
      <div className="ws-h">
        <span>Your workspace</span>
        <button className="ws-add" type="button" aria-label="New folder" title="New folder" onClick={() => setSheet({ mode: "new" })}><Plus className="i" aria-hidden /></button>
      </div>
      <div className="ws-list">
        {folders.map((f, i) => (
          <div key={f.id} className="fold-item">
            <button ref={(el) => { if (el) rows.current.set(f.id, el); else rows.current.delete(f.id); }}
              className={`nav fold${drop === f.id ? " drop" : ""}`} type="button" draggable
              aria-current={current === f.id ? "page" : undefined} aria-label={`${f.name}, ${plural(f.count)}`} aria-keyshortcuts="Shift+F10 Alt+ArrowUp Alt+ArrowDown"
              title={collapsed ? `${f.name} · ${plural(f.count)}` : undefined}
              onClick={() => onOpen(f.id)}
              onContextMenu={(e) => { e.preventDefault(); menu(f, i); }}
              onKeyDown={(e) => {
                if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) { e.preventDefault(); menu(f, i); }
                else if (e.altKey && e.key === "ArrowUp" && i > 0) { e.preventDefault(); api.moveFolder(f.id, i - 1); }
                else if (e.altKey && e.key === "ArrowDown" && i < folders.length - 1) { e.preventDefault(); api.moveFolder(f.id, i + 1); }
              }}
              onDragStart={(e) => { e.dataTransfer.setData(FOLDER_TYPE, String(f.id)); e.dataTransfer.effectAllowed = "move"; }}
              onDragOver={(e) => over(e, f)} onDragLeave={() => setDrop((d) => (d === f.id ? null : d))} onDrop={(e) => dropped(e, f, i)}>
              <FolderIcon icon={f.icon} color={f.color} />
              <span className="fn">{f.name}</span>
              <span className="cnt tab-num" aria-hidden>{f.count}</span>
            </button>
            {!collapsed && <button className="fold-more" type="button" aria-label={`Actions for ${f.name}`} title="More" aria-haspopup="menu" onClick={() => menu(f, i)}><Ellipsis className="i" aria-hidden /></button>}
          </div>
        ))}
        {!folders.length && (
          <button className="nav ws-empty" type="button" title={collapsed ? "New folder" : undefined} onClick={() => setSheet({ mode: "new" })}><FolderPlus className="i" aria-hidden />New folder</button>
        )}
      </div>
      {sheet && <FolderSheet sheet={sheet} folders={folders} onDone={(made) => { setSheet(null); if (made) onOpen(made.id); }} />}
    </div>
  );
}

/** A folder's page: rename it in place, change its icon, search inside it, and its meetings. */
export function FolderPage({ folder, folders, active, onOpenMeeting, onDelete }: {
  folder: api.Folder; folders: api.Folder[]; active: boolean; onOpenMeeting: (id: number) => void; onDelete: (f: api.Folder) => void;
}) {
  const [list, setList] = useState<api.Meeting[] | null>(null);
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const load = useCallback(() => { api.folderMeetings(folder.id, query.trim() || null).then(setList).catch(() => setList([])); }, [folder.id, query]);
  useEffect(() => {
    if (!active) return;
    load();
    const un = listen("folders-changed", load);
    return () => { un.then((f) => f()); };
  }, [active, load]);
  // ⌘F looks inside this folder only.
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") { e.preventDefault(); search.current?.focus(); } };
    addEventListener("keydown", key);
    return () => removeEventListener("keydown", key);
  }, [active]);
  usePageMenu(active, () => [
    { text: "Rename", run: () => setRenaming(true) },
    { text: "Change Icon…", run: () => setSheet({ mode: "icon", folder }) },
    "-",
    { text: "Delete Folder…", run: () => onDelete(folder) },
  ]);
  return (
    <div className="content fpage" hidden={!active}>
      <div className="ttl-row">
        <button className="ttl-icon" type="button" aria-label={`Change the icon for ${folder.name}`} title="Change icon" style={wash(folder.color)} onClick={() => setSheet({ mode: "icon", folder })}>
          <FolderIcon icon={folder.icon} color={folder.color} />
        </button>
        {renaming ? (
          <NameField initial={folder.name} folders={folders} self={folder.id} onDone={() => setRenaming(false)} />
        ) : (
          <h2 className="title"><button className="title-btn" type="button" title="Rename" onClick={() => setRenaming(true)}>{folder.name}</button></h2>
        )}
      </div>
      <p className="fsub">{plural(folder.count)}</p>
      {folder.count > 0 && (
        <label className="field fsearch">
          <SearchIcon className="i" aria-hidden />
          <input ref={search} value={query} placeholder={`Search in ${folder.name}`} aria-label={`Search in ${folder.name}`} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); } }} />
          <kbd>{osKeys("⌘F")}</kbd>
        </label>
      )}
      {list && list.length > 0 && (
        <div className="notes">
          {api.byDay(list).map((g) => (
            <section key={g.label} className="notes" aria-label={g.label}>
              <h3 className="day">{g.label}</h3>
              <div className="rows">
                {g.items.map((m) => (
                  <button key={m.id} type="button" className="mrow" draggable onDragStart={(e) => dragMeeting(e, m)} onClick={() => onOpenMeeting(m.id)}>
                    <span className="mt"><b>{m.title}</b><span>{m.preview || "No transcript"}</span></span>
                    <FolderTags ids={m.folders} folders={folders} except={folder.id} />
                    <span className="tab-num">{api.meetingMeta(m)}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
      {list && !list.length && (folder.count === 0 ? (
        <div className="notes-empty">
          <Mascot mood="sleepy" />
          <b>Nothing in {folder.name} yet</b>
          <span>Drag a meeting here, or use Add to folder on a meeting's page.</span>
        </div>
      ) : (
        <p className="hint">No meetings in {folder.name} match "{query.trim()}".</p>
      ))}
      {sheet && <FolderSheet sheet={sheet} folders={folders} onDone={() => setSheet(null)} />}
    </div>
  );
}

/** The menu items that file a meeting: a tick by each folder it's in, then New Folder…. */
export function fileItems(meetingId: number, folders: api.Folder[], mine: number[], onNew: () => void): MenuItem[] {
  return [
    ...folders.map((f) => ({ text: f.name, checked: mine.includes(f.id), run: () => { api.fileMeeting(meetingId, f.id, !mine.includes(f.id)); } })),
    ...(folders.length ? ["-" as const] : []),
    { text: "New Folder…", run: onNew },
  ];
}

/** Which folders a meeting is in, kept current. */
export function useMeetingFolders(meetingId: number) {
  const [mine, setMine] = useState<number[]>([]);
  useEffect(() => {
    const load = () => { api.meetingFolders(meetingId).then(setMine).catch(() => {}); };
    load();
    const un = listen("folders-changed", load);
    return () => { un.then((f) => f()); };
  }, [meetingId]);
  return mine;
}

/** The Add to folder chip beside a meeting's date, and its New folder sheet. */
export function FolderChip({ meetingId, title, folders, mine, naming, setNaming }: {
  meetingId: number; title: string; folders: api.Folder[]; mine: number[]; naming: boolean; setNaming: (on: boolean) => void;
}) {
  const filed = folders.filter((f) => mine.includes(f.id));
  const label = chipLabel(filed.map((f) => f.name));
  return (
    <>
      <button className={`chip fchip${filed.length ? "" : " add"}`} type="button" aria-haspopup="menu"
        aria-label={filed.length ? `In ${filed.map((f) => f.name).join(", ")}. Change folders` : "Add to folder"} title={filed.map((f) => f.name).join(", ") || undefined}
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); popup(fileItems(meetingId, folders, mine, () => setNaming(true)), { x: r.left, y: r.bottom + 6 }); }}>
        <FolderIcon icon={filed[0]?.icon ?? null} color={filed[0]?.color} />
        <span className="fchip-l">{label}</span>
        <ChevronDown className="i chev" aria-hidden />
      </button>
      {naming && <FolderSheet sheet={{ mode: "new", meeting: { id: meetingId, title } }} folders={folders} onDone={() => setNaming(false)} />}
    </>
  );
}
