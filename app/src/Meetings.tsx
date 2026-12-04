// Phase 6: the meetings library, the meeting screen (live or finished), search and trash.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { CalendarDays, Headphones, MessageSquareText, Mic, NotebookPen, Pause, Play, RotateCcw, RotateCw, Sparkles, Square } from "./icons";
import * as api from "./api";
import { Mascot, saved, setActivity } from "./Mascot";
import { Markdown } from "./Markdown";
import { Agenda, peopleLabel } from "./Agenda";
import { useSetting } from "./prefs";
import { ConfirmSheet, MeetingSheet } from "./Sheets";
import { follow, seekAll } from "./player";
import { InTitleBar, usePageMenu } from "./titlebar";
import { dragMeeting, FolderChip, FolderTags, fileItems, useMeetingFolders } from "./Folders";
import { HERE, keys as osKeys } from "./platform";


/** `record`: Record in the title bar starts a meeting (D34). */
export function Library({ active, onOpen, onStarted, ready, record, folders }: { active: boolean; onOpen: (id: number) => void; onStarted: (id: number) => void; ready: boolean; record: boolean; folders: api.Folder[] }) {
  const [list, setList] = useState<api.Meeting[]>([]);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => { api.meetings(false).then(setList).catch((e) => setError(api.message(e))); }, []);
  useEffect(() => { if (active || record) refresh(); }, [active, record, refresh]);
  // Filing, renaming a folder or the Trash changes the rows' folder tags.
  useEffect(() => { const un = listen("folders-changed", refresh); return () => { un.then((f) => f()); }; }, [refresh]);
  // The first meeting tests the computer's sound and offers the calendar (P10.7).
  const [setupDone] = useSetting("meeting_setup_done", false);
  const [setup, setSetup] = useState<{ event?: api.CalEvent } | null>(null);
  const begin = async (event?: api.CalEvent) => {
    setError(null);
    try { onStarted(await api.startMeeting(undefined, event)); } catch (e) { setError(api.message(e)); }
  };
  const start = (event?: api.CalEvent) => (!setupDone && !list.length ? setSetup({ event }) : begin(event));
  const groups = api.byDay(list);
  const [cal, setCal] = useState(false);
  useEffect(() => {
    if (!cal) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector(".scrim")) setCal(false); };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [cal]);
  return (
    <>
    {record && (
      <InTitleBar>
        <div className="cluster">
          <button type="button" className="primary" onClick={() => start()} disabled={!ready} title={osKeys(`Record a meeting (⇧⌘N): your mic and the computer's sound, written down on ${HERE}`)}>
            <Mic className="i" aria-hidden /><span>Record meeting</span>
          </button>
        </div>
      </InTitleBar>
    )}
    {setup && <MeetingSheet onClose={() => setSetup(null)} onStart={() => { const e = setup.event; setSetup(null); begin(e); }} />}
    <div className={`home${cal ? " agenda-open" : ""}`} hidden={!active}>
    <div className="lib">
    <div className="content">
      <div className="bar">
        <h2 className="title">Meetings</h2>
        {/* Below 1100 px the agenda folds into this button (review #30). */}
        <div className="end"><button className="btn cal-toggle" type="button" aria-expanded={cal} onClick={() => setCal(!cal)}><CalendarDays className="i" aria-hidden />Calendar</button></div>
      </div>
      <p className="page-sub">Calls and meetings, both sides, with their notes and summaries.</p>
      {error && <div className="notice" role="alert"><span>{error}</span></div>}
      <div className="notes">
        {groups.map((g) => (
          <section key={g.label} className="notes" aria-label={g.label}>
            <h3 className="day">{g.label}</h3>
            <div className="rows">
            {g.items.map((m) => (
              <button key={m.id} type="button" className="mrow" draggable onDragStart={(e) => dragMeeting(e, m)} onClick={() => onOpen(m.id)}>
                <span className="mt"><b>{m.title}</b><span>{m.preview || (m.status === "recording" ? "Recording…" : "No transcript")}</span></span>
                <FolderTags ids={m.folders} folders={folders} />
                <span className="tab-num">{api.meetingMeta(m)}</span>
              </button>
            ))}
            </div>
          </section>
        ))}
        {!list.length && (
          <div className="notes-empty">
            <Mascot mood="idle" />
            <b>No meetings yet</b>
            <span>Press Record meeting when a call starts. Let everyone know you're recording.</span>
          </div>
        )}
      </div>
    </div>
    </div>
    <Agenda active={active} onRecord={(e) => start(e)} onOpen={onOpen} />
    </div>
    </>
  );
}

/** The meeting's two tracks (you, them), played together and kept in step (P10.2). The browser keeps
 *  voices at their normal pitch at 1.5× and 2×. */
function useMeetingPlayer(paths: string[], lengthSecs: number) {
  const els = useRef<HTMLAudioElement[]>([]);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [on, setOn] = useState(false);
  const [speed, setSpeed] = useState(1);
  const key = paths.join("|");
  useEffect(() => {
    els.current.forEach((a) => a.pause());
    els.current = paths.map((p) => {
      const a = new Audio(convertFileSrc(p)) as HTMLAudioElement & { webkitPreservesPitch?: boolean };
      a.preservesPitch = true;
      a.webkitPreservesPitch = true;
      a.preload = "metadata";
      a.onloadedmetadata = () => setDur(Math.max(...els.current.map((x) => x.duration || 0)));
      return a;
    });
    const lead = els.current[0];
    if (lead) {
      lead.ontimeupdate = () => {
        setT(lead.currentTime);
        follow(lead, els.current.slice(1));
      };
      lead.onended = () => setOn(false);
    }
    setT(0); setOn(false);
    return () => els.current.forEach((a) => a.pause());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const seek = useCallback((s: number) => {
    setT(seekAll(els.current, s, dur));
  }, [dur]);
  const play = useCallback(() => { els.current.forEach((a) => { a.play().catch(() => {}); }); setOn(true); }, []);
  const pause = useCallback(() => { els.current.forEach((a) => a.pause()); setOn(false); }, []);
  const rate = useCallback((r: number) => { els.current.forEach((a) => { a.playbackRate = r; }); setSpeed(r); }, []);
  return { ready: paths.length > 0, t, dur: dur || lengthSecs, on, speed, seek, play, pause, rate };
}

/** `record`: this meeting is recording and on screen, so its Pause and Finish sit in the title bar (D34). */
export function MeetingView({ id, active, record, onLive, onClosed, focusMs, onChooseAi, folders }: { id: number; active: boolean; record: boolean; onLive: (live: api.ActiveMeeting | null) => void; onClosed: () => void; focusMs?: number | null; onChooseAi: () => void; folders: api.Folder[] }) {
  const mine = useMeetingFolders(id);
  const [naming, setNaming] = useState(false);
  const [m, setM] = useState<api.Meeting | null>(null);
  const [lines, setLines] = useState<api.Line[]>([]);
  const [live, setLive] = useState<api.ActiveMeeting | null>(null);
  const [tab, setTab] = useState<"transcript" | "notes" | "summary">("transcript");
  const [summary, setSummary] = useState("");
  const [writing, setWriting] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [ai, setAi] = useState<api.AiState | null>(null);
  const cur = api.currentAi(ai);
  const [showHidden, setShowHidden] = useState(false);
  const [toast, setToast] = useState(false);
  const [behind, setBehind] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [title, setTitle] = useState("");
  const [audio, setAudio] = useState<string[]>([]);
  const player = useMeetingPlayer(audio, m?.ended_at ? (m.ended_at - m.started_at) / 1000 : 0);
  const bottom = useRef<HTMLDivElement>(null);
  const write = () => { setSummary(""); setSummaryError(null); setWriting(true); api.summarize(id).catch((e) => { setWriting(false); setSummaryError(api.message(e)); }); };

  const load = useCallback(async () => {
    const d = await api.meeting(id);
    setM(d.meeting); setLines(d.lines); setNotes(d.meeting.notes); setTitle(d.meeting.title); setSummary(d.meeting.summary ?? "");
    api.aiState().then(setAi).catch(() => {});
    const a = await api.activeMeeting();
    setLive(a && a.id === id ? a : null);
    if (a && a.id === id && a.secs < 3) { setToast(true); setTimeout(() => setToast(false), 4000); }
  }, [id]);
  useEffect(() => { load(); }, [load]);

  // Live lines, the falling-behind notice and backfill progress (P6.4, P6.5).
  useEffect(() => {
    const u1 = listen<{ line: api.Line }>("meeting-line", (e) => {
      const l = e.payload.line;
      if (l.meeting_id !== id) return;
      setLines((all) => (all.some((x) => x.id === l.id) ? all.map((x) => (x.id === l.id ? l : x)) : [...all, l].sort((a, b) => a.start_ms - b.start_ms)));
    });
    const u2 = listen("meeting-behind", () => setBehind(true));
    const u3 = listen<number>("meeting-progress", (e) => setProgress(e.payload));
    // Call detection finished this meeting because the call ended.
    const u5 = listen<number>("meeting-ended", (e) => { if (e.payload === id) { setProgress(null); saved(); load(); } });
    // The summary streams in token by token (P7.4).
    const u4 = listen<api.StreamEvent>("summary", (e) => {
      const p = e.payload;
      if (p.id !== id) return;
      if (p.token) { setWriting(true); setSummary((x) => x + p.token); }
      if (p.done) { setWriting(false); if (p.error) setSummaryError(p.error); else api.meeting(id).then((d) => setM(d.meeting)); }
    });
    return () => { [u1, u2, u3, u4, u5].forEach((u) => u.then((f) => f())); };
  }, [id, load]);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => { api.activeMeeting().then((a) => setLive(a && a.id === id ? a : null)); }, 1000);
    return () => clearInterval(t);
  }, [live, id]);
  useEffect(() => { if (live && tab === "transcript") bottom.current?.scrollIntoView({ block: "end" }); }, [lines.length, live, tab]);
  // A citation opens the meeting at that moment (P7.5).
  const [focus, setFocus] = useState<number | null>(null);
  useEffect(() => {
    if (focusMs == null || !lines.length) return;
    setTab("transcript");
    const target = lines.reduce((best, l) => (Math.abs(l.start_ms - focusMs) < Math.abs(best.start_ms - focusMs) ? l : best), lines[0]);
    setFocus(target.id);
    setTimeout(() => document.getElementById(`line-${target.id}`)?.scrollIntoView({ block: "center" }), 50);
  }, [focusMs, lines]);
  // Notes save half a second after you stop typing.
  useEffect(() => {
    if (!m || notes === m.notes) return;
    const t = setTimeout(() => { api.setMeetingNotes(id, notes); setM((x) => (x ? { ...x, notes } : x)); }, 500);
    return () => clearTimeout(t);
  }, [notes, m, id]);

  const finish = async () => {
    setError(null);
    setActivity({ mood: "thinking", word: "Writing" });
    try { setProgress(0); await api.finishMeeting(); saved(); setProgress(null); await load(); } catch (e) { setActivity(null); setError(api.message(e)); setProgress(null); }
  };
  // The title bar says Recording or Paused while this meeting records (P10.4).
  const paused = live?.paused;
  useEffect(() => {
    if (paused !== undefined) setActivity({ mood: paused ? "idle" : "listening", word: paused ? "Paused" : "Recording" });
  }, [paused]);
  const exportMd = async () => {
    const path = await save({ defaultPath: `${title || "Meeting"}.md`, filters: [{ name: "Markdown", extensions: ["md"] }] });
    if (path) await api.exportMeeting(id, path).catch((e) => setError(api.message(e)));
  };
  useEffect(() => {
    if (!live && m?.ended_at) api.audioPaths("meeting", String(id)).then(setAudio).catch(() => setAudio([]));
  }, [id, live, m?.ended_at]);
  useEffect(() => { if (!active) player.pause(); }, [active, player]);
  // Space plays and pauses, unless you're typing.
  useEffect(() => {
    if (!active || !player.ready || tab !== "transcript") return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== " " || el.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      if (player.on) player.pause(); else player.play();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, player, tab]);
  // The shell learns at once when this meeting starts, pauses or ends.
  const wasLive = useRef(false);
  useEffect(() => {
    if (live) { wasLive.current = true; onLive(live); } else if (wasLive.current) { wasLive.current = false; onLive(null); }
  }, [live, onLive]);
  const titleRef = useRef<HTMLInputElement>(null);
  const transcript = () => lines.filter((l) => !l.hidden).map((l) => `${l.track === "me" ? "You" : "Them"} ${api.clock(l.start_ms)}\n${l.text}`).join("\n\n");
  usePageMenu(active, () => [
    { text: "Rename", run: () => { titleRef.current?.focus(); titleRef.current?.select(); } },
    { text: "Copy Transcript", run: () => navigator.clipboard.writeText(transcript()), enabled: lines.length > 0 },
    { text: "Add to Folder", items: fileItems(id, folders, mine, () => setNaming(true)) },
    { text: "Export…", run: exportMd, enabled: !live },
    "-",
    { text: "Move to Trash", run: () => { api.trashMeeting(id, true).then(onClosed); }, enabled: !live },
  ]);
  const hiddenCount = lines.filter((l) => l.hidden).length;
  const shown = useMemo(() => lines.filter((l) => showHidden || !l.hidden), [lines, showHidden]);
  // The line playing: the last one that started before now.
  const playingId = useMemo(() => {
    if (!player.ready || (!player.on && player.t === 0)) return null;
    let cur: number | null = null;
    for (const l of shown) if (l.start_ms / 1000 <= player.t + 0.05) cur = l.id;
    return cur;
  }, [shown, player.ready, player.on, player.t]);
  if (!m) return <div className="content" hidden={!active} />;

  return (
    <div className="content" hidden={!active}>
      <input ref={titleRef} className="title title-edit" value={title} aria-label="Meeting title" onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== m.title && api.renameMeeting(id, title)} />
      <div className="bar">
        {(() => {
          const ev: api.CalEvent | null = m.event ? JSON.parse(m.event) : null;
          return ev ? (
            <>
              <span className="chip" title="From your calendar"><CalendarDays className="i" aria-hidden />{api.dayLabel(ev.start)} · {api.clockTime(ev.start)}–{api.clockTime(ev.end)} · {ev.calendar}</span>
              {ev.attendees.length > 0 && <span className="chip" title={ev.attendees.map((p) => p.name || p.email).join(", ")}>{peopleLabel(ev.attendees)}</span>}
            </>
          ) : <span className="chip"><CalendarDays className="i" aria-hidden />{api.dayLabel(m.started_at)} · {api.meetingMeta(m)}</span>;
        })()}
        <FolderChip meetingId={id} title={title || m.title} folders={folders} mine={mine} naming={naming} setNaming={setNaming} />
      </div>
      {record && live && (
        <InTitleBar>
          <div className={`cluster${live.paused ? "" : " recording"}`}>
            <span className="live tab-num"><i className="lamp" />{api.clock(live.secs * 1000)}</span>
            <button type="button" onClick={() => api.pauseMeeting(!live.paused).then(() => setLive({ ...live, paused: !live.paused }))}>
              {live.paused ? <Play className="i" aria-hidden /> : <Pause className="i" aria-hidden />}{live.paused ? "Resume" : "Pause"}
            </button>
            <button type="button" className="primary" onClick={finish}><Square className="i" aria-hidden />Finish</button>
          </div>
        </InTitleBar>
      )}
      {toast && <div className="notice" role="status"><span>Let everyone know you're recording.</span></div>}
      {live?.errors.length ? <div className="notice" role="alert"><span>{live.errors.join(" ")}</span></div> : null}
      {behind && live && <div className="notice" role="status"><span>Transcription is falling behind. The recording keeps everything, and Bingsu catches up when you finish.</span></div>}
      {progress !== null && <div className="notice" role="status"><span>Transcribing… {Math.round(progress * 100)}%</span></div>}
      {error && <div className="notice" role="alert"><span>{error}</span></div>}
      {/* A segmented tab bar with icons (D35); the hidden-lines switch sits beside it. */}
      <div className="tabbar">
        <div className="tabs" role="tablist" aria-label="Meeting" onKeyDown={(e) => {
          // Left and right move between the tabs, as on a Mac.
          const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
          if (!d) return;
          const ids: (typeof tab)[] = live ? ["transcript", "notes"] : ["transcript", "notes", "summary"];
          const n = ids[(ids.indexOf(tab) + d + ids.length) % ids.length];
          e.preventDefault(); setTab(n); document.getElementById(`mt-${n}`)?.focus();
        }}>
          <button className="tab" role="tab" type="button" id="mt-transcript" aria-controls="mt-panel" tabIndex={tab === "transcript" ? 0 : -1} aria-selected={tab === "transcript"} onClick={() => setTab("transcript")}><MessageSquareText className="i" aria-hidden />Transcript</button>
          <button className="tab" role="tab" type="button" id="mt-notes" aria-controls="mt-panel" tabIndex={tab === "notes" ? 0 : -1} aria-selected={tab === "notes"} onClick={() => setTab("notes")}><NotebookPen className="i" aria-hidden />My notes</button>
          {!live && <button className="tab" role="tab" type="button" id="mt-summary" aria-controls="mt-panel" tabIndex={tab === "summary" ? 0 : -1} aria-selected={tab === "summary"} onClick={() => setTab("summary")}><Sparkles className="i" aria-hidden />Summary</button>}
        </div>
        {hiddenCount > 0 && tab === "transcript" && (
          <label className="hidden-toggle"><input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> Show {hiddenCount} hidden {hiddenCount === 1 ? "line" : "lines"}</label>
        )}
      </div>
      {tab === "transcript" ? (
        <>
        <div className="lines" id="mt-panel" role="tabpanel" aria-labelledby="mt-transcript" aria-live="polite">
          {hiddenCount > 0 && <p className="hint"><Headphones size={13} aria-hidden /> Some lines were your speakers echoing into the mic, so they're hidden. Headphones prevent it.</p>}
          {shown.map((l) => {
            // A line plays from just before it starts, by click or by Return and Space.
            const playable = player.ready && !live;
            const hear = () => { player.seek(l.start_ms / 1000 - 1); player.play(); };
            return (
            <div key={l.id} id={`line-${l.id}`} className={`utt ${l.track}${l.hidden ? " hidden-echo" : ""}${focus === l.id ? " focus" : ""}${playingId === l.id ? " playing" : ""}${playable ? " playable" : ""}`}
              role={playable ? "button" : undefined} tabIndex={playable ? 0 : undefined}
              onClick={playable ? hear : undefined}
              onKeyDown={playable ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); hear(); } } : undefined}>
              <span className="who">{l.track === "me" ? "You" : "Them"}<time>{api.clock(l.start_ms)}</time></span>
              <p className="bubble">{l.text}</p>
            </div>
            );
          })}
          {!shown.length && <p className="hint">{live ? "Listening… lines appear here after each pause." : "No transcript for this meeting."}</p>}
          <div ref={bottom} />
        </div>
          {player.ready && !live && (
            <div className="player" role="group" aria-label="The recording">
              <button className="pl-play" type="button" onClick={() => (player.on ? player.pause() : player.play())} aria-label={player.on ? "Pause" : "Play"}>
                {player.on ? <Pause className="i" aria-hidden /> : <Play className="i" aria-hidden />}
              </button>
              <button className="ghost" type="button" onClick={() => player.seek(player.t - 15)} aria-label="Back 15 seconds" title="Back 15 s"><RotateCcw className="i" aria-hidden /></button>
              <button className="ghost" type="button" onClick={() => player.seek(player.t + 15)} aria-label="Forward 15 seconds" title="Forward 15 s"><RotateCw className="i" aria-hidden /></button>
              <span className="pl-time tab-num">{api.clock(player.t * 1000)}</span>
              <input className="pl-range" type="range" min={0} max={player.dur || 0} step={0.1} value={player.t} onChange={(e) => player.seek(+e.target.value)} aria-label="Position in the recording" />
              <span className="pl-time tab-num">{api.clock(player.dur * 1000)}</span>
              <button className="pl-speed" type="button" onClick={() => player.rate(player.speed === 1 ? 1.5 : player.speed === 1.5 ? 2 : 1)} aria-label={`Playback speed, ${player.speed} times`}>{player.speed}×</button>
            </div>
          )}
        </>
      ) : tab === "summary" ? (
        <div className="panel" id="mt-panel" role="tabpanel" aria-labelledby="mt-summary">
          {summary && <Markdown text={summary} />}
          {summary && !writing && m?.summary_by && <p className="note-line summary-by">Written by {m.summary_by}</p>}
          {writing && !summary && <div className="vc-row"><Mascot mood="thinking" /><span className="hint">{cur?.company ? `${cur.name} is writing the summary…` : `Writing the summary on ${HERE}…`}</span></div>}
          {summaryError && <div className="notice" role="alert"><span>{summaryError}</span></div>}
          {!writing && (!cur ? (
            <div className="notice"><span>Pick an AI in Settings → AI to get summaries.</span><button className="btn" type="button" onClick={onChooseAi}>Choose an AI</button></div>
          ) : !summary && cur.company ? (
            // An online AI never gets the meeting until you click (D23).
            <div className="alert">
              <Mascot mood="thinking" />
              <div><b>Summarize with {cur.name}?</b><span>Sends the whole meeting to {cur.company}. Nothing has been sent yet.</span></div>
              <div className="acts"><button className="btn primary" type="button" onClick={write}>Summarize with {cur.name}</button><button className="btn" type="button" onClick={onChooseAi}>Change AI</button></div>
            </div>
          ) : (
            <div className="bar">
              <button className="btn primary" type="button" onClick={write}>{summary ? "Regenerate" : "Write a summary"}</button>
              <span className="hint">{cur.company ? `Sends the whole meeting to ${cur.company} through ${cur.name}.` : `Made on ${HERE} from the transcript and your notes.`}</span>
            </div>
          ))}
        </div>
      ) : (
        <textarea className="meeting-notes" id="mt-panel" value={notes} placeholder="Type your notes here. They're saved as you go." aria-label="My notes" onChange={(e) => setNotes(e.target.value)} />
      )}
    </div>
  );
}

/** Meetings and notes you deleted, by the day you deleted them; each goes for good after 30 days. */
type Gone = { at: number } & ({ m: api.Meeting; n?: never } | { n: api.TrashedNote; m?: never });
const firstLine = (t: string) => t.trim().split("\n")[0];
export function TrashPage({ active }: { active: boolean }) {
  const [list, setList] = useState<Gone[]>([]);
  const [asking, setAsking] = useState<Gone | null>(null);
  const refresh = useCallback(() => {
    Promise.all([api.meetings(true), api.notesTrashed()]).then(([ms, ns]) => setList([
      ...ms.map((m): Gone => ({ at: m.trashed_at ?? m.started_at, m })),
      ...ns.map((n): Gone => ({ at: n.trashed_at, n })),
    ].sort((a, b) => b.at - a.at)));
  }, []);
  useEffect(() => { if (active) refresh(); }, [active, refresh]);
  const restore = (g: Gone) => (g.m ? api.trashMeeting(g.m.id, false) : api.noteRestore(g.n.id)).then(refresh);
  const destroy = (g: Gone) => (g.m ? api.deleteMeeting(g.m.id) : api.noteDeleteForever(g.n.id)).then(refresh);
  return (
    <div className="content" hidden={!active}>
      <h2 className="title">Trash</h2>
      {list.length > 0 && <p className="page-sub">Meetings and notes here are deleted for good after 30 days.</p>}
      <div className="notes">
        {api.byDay(list, (g) => g.at, "Deleted").map((day) => (
          <section key={day.label} className="notes" aria-label={day.label}>
            <h3 className="day">{day.label}</h3>
            <div className="rows">
              {day.items.map((g) => (
                <div key={g.m ? `m${g.m.id}` : `n${g.n.id}`} className="mrow still">
                  <span className="mt"><b>{g.m ? g.m.title : firstLine(g.n.text)}</b></span>
                  <span className="tab-num">{g.m ? `Meeting, ${api.dayLabel(g.m.started_at)}, ${api.meetingMeta(g.m)}` : `Note, ${api.dayLabel(g.n.created_at)}`}</span>
                  <button className="btn" type="button" onClick={() => restore(g)}><RotateCcw className="i" aria-hidden />Restore</button>
                  <button className="btn outline danger-text" type="button" onClick={() => setAsking(g)}>Delete forever…</button>
                </div>
              ))}
            </div>
          </section>
        ))}
        {!list.length && <div className="notes-empty"><Mascot mood="sleepy" /><b>Trash is empty</b><span>Meetings and notes you delete wait here for 30 days, then go for good.</span></div>}
      </div>
      {asking && <ConfirmSheet
        title={asking.m ? `Delete “${asking.m.title}” for good?` : "Delete this note for good?"}
        body={asking.m ? "Its recording, transcript and notes go too. This can't be undone." : "Its text and recording go too. This can't be undone."}
        action="Delete forever"
        onCancel={() => setAsking(null)} onConfirm={() => { const g = asking; setAsking(null); destroy(g); }} />}
    </div>
  );
}
