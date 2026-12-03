// The Notes page (PRD 8.2, 8.3): dictate or type a note, read any note aloud, save it as a WAV.
import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useSetting } from "./prefs";
import { save } from "@tauri-apps/plugin-dialog";
import { Copy, Download, Mic, Pause, Play, Square, Trash2, Type } from "./icons";
import * as api from "./api";
import { Mascot, saved as giggleSaved, setActivity, type Mood } from "./Mascot";
import { Meter, useMeter } from "./Meter";
import { VoiceSheet } from "./Sheets";
import { InTitleBar, usePageMenu } from "./titlebar";
import { keys as osKeys } from "./platform";

type Stats = { audio_secs: number; process_ms: number; model: string; audio?: boolean };
type Note = { id: string; kind: "dictated" | "typed"; text: string; created_at: number; stats?: Stats };
type Reading = { id: string; line?: string; played?: number; total?: number | null };
type Alert = { mood: Mood; title: string; text: string; details?: string };

const MAX_CHARS = 5000; // streaming (P5.1) lifted v1's 500
const COUNT_FROM = 4500;
const NOTHING_HEARD = "Didn't catch anything. Check your microphone.";

const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const mmss = (s: number) => api.clock(s * 1000);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function dayLabel(ms: number) {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}

function metaLine(n: Note) {
  if (n.kind === "typed" || !n.stats) return `${time(n.created_at)}, typed`;
  return time(n.created_at);
}
/** The numbers behind a dictated note, for its tooltip (principle 4). */
const details = (n: Note) => (n.stats ? `${n.stats.audio_secs.toFixed(1)} s of speech, finished ${(n.stats.process_ms / 1000).toFixed(2)} s after Stop, by ${n.stats.model}` : undefined);
const mmssOf = mmss;

function NoteCard(props: {
  note: Note;
  ready: boolean;
  canSpeak: boolean;
  reading: Reading | null;
  flash?: string;
  autoFocus: boolean;
  onText: (text: string) => void;
  onBlurEmpty: () => void;
  onRead: () => void;
  onCopy: () => void;
  onSave: () => void;
  onDelete: () => void;
  playing: { id: string; at: number } | null;
  onPlay: () => void;
}) {
  const { note, reading } = props;
  const isReading = reading?.id === note.id;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (props.autoFocus) ref.current?.focus(); }, [props.autoFocus]);
  const count = note.text.length;
  return (
    <article className="note">
      <textarea
        ref={ref}
        className="note-text"
        aria-label="Note"
        placeholder="Type or paste a note…"
        value={note.text}
        maxLength={MAX_CHARS}
        rows={1}
        onChange={(e) => props.onText(e.target.value)}
        onBlur={() => {
          // Leaving the window shouldn't delete a note you're still writing.
          setTimeout(() => { if (document.hasFocus() && !ref.current?.value.trim()) props.onBlurEmpty(); }, 0);
        }}
      />
      <div className="row">
        <span className="stat">
          {note.kind === "dictated" ? <Mic className="i" aria-hidden /> : <Type className="i" aria-hidden />}
          <span title={details(note)}>{props.flash ?? (isReading ? reading?.line : undefined) ?? metaLine(note)}</span>
          {note.stats?.audio && (
            <button className={`playpill${props.playing?.id === note.id ? " on" : ""}`} type="button" onClick={props.onPlay} aria-label={props.playing?.id === note.id ? "Pause your recording" : "Play your recording"} title="Your recording">
              {props.playing?.id === note.id ? <Pause className="i" aria-hidden /> : <Play className="i" aria-hidden />}
              <span className="tab-num">{mmssOf(props.playing?.id === note.id ? Math.max(0, note.stats.audio_secs - props.playing.at) : note.stats.audio_secs)}</span>
              <i><b style={{ width: props.playing?.id === note.id ? `${Math.min(100, (props.playing.at / note.stats.audio_secs) * 100)}%` : 0 }} /></i>
            </button>
          )}
          {count > COUNT_FROM && <span className={`count${count >= MAX_CHARS ? " over" : ""}`}>{count}/{MAX_CHARS}</span>}
        </span>
        <span className="acts">
          <button className="btn" type="button" onClick={props.onRead} disabled={!note.text.trim()}>
            {isReading ? <Square className="i" aria-hidden /> : <Play className="i" aria-hidden />}
            <span>{isReading ? "Stop" : "Read aloud"}</span>
          </button>
          <button className="ghost" type="button" onClick={props.onCopy} disabled={!note.text.trim()} aria-label="Copy" title="Copy">
            <Copy className="i" aria-hidden />
          </button>
          <button className="ghost" type="button" onClick={props.onSave} disabled={!props.canSpeak || !note.text.trim()} aria-label="Save as WAV…" title={props.canSpeak ? "Save as WAV…" : "Read aloud once to pick a voice"}>
            <Download className="i" aria-hidden />
          </button>
          <button className="ghost" type="button" onClick={props.onDelete} aria-label="Delete note" title="Delete">
            <Trash2 className="i" aria-hidden />
          </button>
        </span>
      </div>
      {isReading && (
        <div className={`progress${reading?.total ? "" : " indet"}`} aria-hidden="true">
          <i style={reading?.total ? { width: `${Math.min(100, ((reading.played ?? 0) / reading.total) * 100)}%` } : undefined} />
        </div>
      )}
    </article>
  );
}

/** `record`: Record in the title bar is this page's (D34); `onBusy` tells the shell a note is recording. */
export function Notes(props: { active: boolean; ready: boolean; loading: boolean; loaded: api.Loaded | null; goNotes: () => void; record: boolean; onBusy: (busy: boolean) => void }) {
  const voices = props.loaded?.voices ?? [];
  const canSpeak = voices.length > 0;
  const [notes, setNotes] = useState<Note[]>([]);
  const [loaded, setLoaded] = useState(false);
  // Shared with Settings → General → Read aloud.
  const [voice, setVoice] = useSetting("voice", "bria");
  const [speed] = useSetting("speed", 1);
  const [phase, setPhase] = useState<"idle" | "recording" | "writing">("idle");
  const [elapsed, setElapsed] = useState(0);
  // The words so far while a note records (P10.1), and the recording being played back (P10.2).
  const [live, setLive] = useState<{ id: string; text: string } | null>(null);
  const [playing, setPlaying] = useState<{ id: string; at: number } | null>(null);
  const player = useRef<HTMLAudioElement | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ id: string; text: string } | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: { note: Note; index: number } } | null>(null);
  const [alert, setAlert] = useState<Alert | null>(null);
  const timers = useRef<{ rec?: number; read?: number; notice?: number; flash?: number }>({});
  const startedAt = useRef(0);
  const meter = useMeter();

  // Load notes (from the database since Phase 6) and the chosen voice (FR-18, FR-21).
  const saved = useRef(new Map<string, string>());
  const [reloads, setReloads] = useState(0);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = ((await api.notesList()) as unknown as Note[]).filter((n) => n.text.trim());
      if (cancelled) return;
      list.forEach((n) => saved.current.set(n.id, JSON.stringify(n)));
      setNotes(list);
      setLoaded(true);
    })();
    return () => { cancelled = true; };
  }, [reloads]);
  // A dictation saved as a note from History (P10.3).
  useEffect(() => {
    const u = listen("notes-changed", () => setReloads((n) => n + 1));
    return () => { u.then((f) => f()); };
  }, []);
  // Save what changed, 300 ms after you stop typing; delete what's gone.
  useEffect(() => {
    if (!loaded) return;
    const t = window.setTimeout(() => {
      for (const n of notes) {
        const key = JSON.stringify(n);
        if (n.text.trim() && saved.current.get(n.id) !== key) {
          saved.current.set(n.id, key);
          api.noteSave(n as unknown as api.DbNote);
        }
      }
      const ids = new Set(notes.map((n) => n.id));
      for (const id of [...saved.current.keys()]) {
        if (!ids.has(id)) { saved.current.delete(id); api.noteDelete(id); }
      }
    }, 300);
    return () => clearTimeout(t);
  }, [notes, loaded]);
  useEffect(() => {
    if (voices.length && !voices.includes(voice)) setVoice(voices[0]);
  }, [voices, voice]);

  const showNotice = (text: string, undo?: { note: Note; index: number }) => {
    clearTimeout(timers.current.notice);
    setNotice({ text, undo });
    timers.current.notice = window.setTimeout(() => setNotice(null), 5000);
  };
  const flashMeta = (id: string, text: string) => {
    clearTimeout(timers.current.flash);
    setFlash({ id, text });
    timers.current.flash = window.setTimeout(() => setFlash(null), 1600);
  };
  // The title says what failed; the text is the reason and the fix.
  const showError = (e: unknown, title: string) => {
    const text = api.message(e);
    if (text.startsWith("Bingsu can't hear")) setAlert({ mood: "worried", title: "Bingsu can't hear anything", text: text.replace(/^Bingsu can't hear anything\.\s*/, ""), details: text });
    else setAlert({ mood: "worried", title, text, details: text });
  };

  const stopReading = useCallback(() => {
    clearTimeout(timers.current.read);
    setReading(null);
    api.stopSpeaking().catch(() => {});
  }, []);

  const stopRec = useCallback(async () => {
    clearInterval(timers.current.rec);
    setPhase("writing");
    setActivity({ mood: "thinking", word: "Writing" });
    try {
      const t = await api.stopNote();
      giggleSaved();
      const note: Note = { id: t.id, kind: "dictated", text: t.text, created_at: Date.now(), stats: { audio_secs: t.audio_secs, process_ms: t.process_ms, model: t.model, audio: true } };
      setNotes((ns) => [note, ...ns]);
    } catch (e) {
      setActivity(null);
      const text = api.message(e);
      if (text === NOTHING_HEARD) showNotice(text);
      else showError(e, "Couldn't write the note");
    } finally {
      setPhase("idle");
      setElapsed(0);
      setLive(null);
      meter.push(0);
    }
  }, [meter]);

  const startRec = useCallback(async () => {
    if (!props.ready || phase !== "idle") return;
    props.goNotes();
    setAlert(null);
    setNotice(null);
    clearTimeout(timers.current.read);
    setReading(null); // Rust stops the clip before opening the mic (FR-23)
    try {
      stopPlaying();
      const id = await api.startNote(meter.push);
      setLive({ id, text: "" });
      startedAt.current = performance.now();
      setElapsed(0);
      setPhase("recording");
      setActivity({ mood: "listening", word: "Listening" });
    } catch (e) {
      showError(e, "Couldn't start recording");
    }
  }, [props, phase, meter]);

  // Streaming read-aloud progress (P5.1): played and, once known, the total.
  useEffect(() => {
    const un = listen<{ state: string; played_secs: number; total_secs: number | null }>("speech", (e) => {
      const p = e.payload;
      setReading((r) => (!r ? r : p.state === "ended" ? null : { ...r, played: p.played_secs, total: p.total_secs }));
    });
    return () => { un.then((f) => f()); };
  }, []);

  // The timer. There's no length limit (P10.1); a nearly full disk stops it and keeps what's there.
  useEffect(() => {
    if (phase !== "recording") return;
    timers.current.rec = window.setInterval(() => setElapsed((performance.now() - startedAt.current) / 1000), 200);
    return () => clearInterval(timers.current.rec);
  }, [phase]);
  useEffect(() => {
    const u1 = listen<{ id: string; text: string }>("note-text", (e) => setLive((l) => (l && l.id === e.payload.id ? { ...l, text: e.payload.text } : l)));
    const u2 = listen<string>("recording-low-disk", (e) => { stopRec(); showNotice(e.payload); });
    return () => { [u1, u2].forEach((u) => u.then((f) => f())); };
  }, [stopRec]);

  // Listening back (P10.2): one player for every note's recording.
  const stopPlaying = useCallback(() => {
    player.current?.pause();
    setPlaying(null);
  }, []);
  const play = async (note: Note) => {
    if (playing?.id === note.id) return stopPlaying();
    stopReading();
    const [path] = await api.audioPaths("note", note.id).catch(() => [] as string[]);
    if (!path) { showNotice("This note's recording was deleted. The text stays."); return; }
    player.current?.pause();
    const a = new Audio(convertFileSrc(path));
    player.current = a;
    a.ontimeupdate = () => setPlaying({ id: note.id, at: a.currentTime });
    a.onended = () => setPlaying(null);
    setPlaying({ id: note.id, at: 0 });
    a.play().catch((e) => { setPlaying(null); showError(e, "Couldn't play the recording"); });
  };
  useEffect(() => () => player.current?.pause(), []);

  const toggleRec = useCallback(() => (phase === "recording" ? stopRec() : startRec()), [phase, startRec, stopRec]);

  const newNote = useCallback(() => {
    props.goNotes();
    const note: Note = { id: newId(), kind: "typed", text: "", created_at: Date.now() };
    setNotes((ns) => [note, ...ns]);
    setFocusId(note.id);
  }, [props]);

  // The first Read aloud asks for a voice (P10.7), then reads the note it was asked for.
  const [voiceFor, setVoiceFor] = useState<Note | null>(null);
  const [pendingRead, setPendingRead] = useState<Note | null>(null);
  useEffect(() => {
    if (pendingRead && voices.includes(voice)) { const n = pendingRead; setPendingRead(null); read(n); }
  }, [pendingRead, voices, voice]); // eslint-disable-line react-hooks/exhaustive-deps
  const read = async (note: Note) => {
    if (!canSpeak) { setVoiceFor(note); return; }
    if (reading?.id === note.id) return stopReading();
    stopPlaying();
    clearTimeout(timers.current.read);
    setReading({ id: note.id });
    try {
      const s = await api.speak(note.text, voice, speed);
      setReading({ id: note.id, line: `${cap(s.voice)} is reading`, played: 0, total: null });
    } catch (e) {
      setReading(null);
      showError(e, "Couldn't read it aloud");
    }
  };

  const saveWav = async (note: Note) => {
    const stamp = new Date(note.created_at).toISOString().slice(0, 16).replace("T", " ").replace(":", ".");
    const path = await save({ defaultPath: `Bingsu note ${stamp}.wav`, filters: [{ name: "WAV audio", extensions: ["wav"] }] });
    if (!path) return;
    flashMeta(note.id, "Saving…");
    try {
      await api.saveSpeech(note.text, voice, speed, path);
      flashMeta(note.id, `Saved ${path.split(/[\\/]/).pop()}`);
    } catch (e) {
      setFlash(null);
      showError(e, "Couldn't save the audio");
    }
  };

  const copy = async (note: Note) => {
    await navigator.clipboard.writeText(note.text);
    flashMeta(note.id, "Copied");
  };

  const remove = (note: Note, undoable: boolean) => {
    const index = notes.findIndex((n) => n.id === note.id);
    if (index < 0) return;
    if (reading?.id === note.id) stopReading();
    setNotes((ns) => ns.filter((n) => n.id !== note.id));
    if (undoable) showNotice("Note moved to Trash.", { note, index });
  };

  const undo = () => {
    const u = notice?.undo;
    if (!u) return;
    setNotes((ns) => [...ns.slice(0, u.index), u.note, ...ns.slice(u.index)]);
    setNotice(null);
  };

  const { onBusy } = props;
  useEffect(() => onBusy(phase !== "idle"), [phase, onBusy]);
  // The voice lives in ⋯ (D35): the page is just its title and its notes.
  usePageMenu(props.active, () => [
    { text: "New Note", run: newNote },
    canSpeak
      ? { text: "Voice", items: voices.map((v) => ({ text: cap(v), checked: v === voice, run: () => setVoice(v) })) }
      : { text: "Voice: None Yet", enabled: false },
  ]);

  // The palette asks for these by event (P5.11).
  useEffect(() => {
    const rec = () => toggleRec();
    const add = () => newNote();
    window.addEventListener("bingsu:record", rec);
    window.addEventListener("bingsu:new-note", add);
    return () => { window.removeEventListener("bingsu:record", rec); window.removeEventListener("bingsu:new-note", add); };
  }, [toggleRec, newNote]);

  // Shortcuts (FR-5): ⌘R records and stops, ⌘N adds a note, Esc stops recording or reading.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A sheet or ⌘K on top owns the keys, and its Esc closes only itself.
      if (e.defaultPrevented || document.querySelector(".scrim")) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && !e.shiftKey && !e.altKey && key === "r") {
        e.preventDefault(); // WebView2 would reload the page on Ctrl+R
        toggleRec();
      } else if (mod && !e.shiftKey && !e.altKey && key === "n") {
        e.preventDefault();
        newNote();
      } else if (e.key === "Escape" && props.active) { // elsewhere Esc closes Settings or Help, not your note
        if (phase === "recording") { e.preventDefault(); stopRec(); }
        else if (reading) { e.preventDefault(); stopReading(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleRec, newNote, stopRec, stopReading, phase, reading, props.active]);

  // Notes grouped under day headings, newest first.
  const groups: { label: string; items: Note[] }[] = [];
  for (const n of notes) {
    const label = dayLabel(n.created_at);
    if (groups.at(-1)?.label === label) groups.at(-1)!.items.push(n);
    else groups.push({ label, items: [n] });
  }
  const busy = phase !== "idle";
  const empty = loaded && notes.length === 0 && !busy && !notice;

  return (
    <div className="content" hidden={!props.active}>
          {voiceFor && <VoiceSheet onClose={() => setVoiceFor(null)} onReady={(v) => { setVoice(v); setPendingRead(voiceFor); setVoiceFor(null); }} />}
          <h2 className="title">Notes</h2>
          <p className="page-sub">Voice notes you record here in Bingsu, as long as you like.</p>

          {props.record && (
            <InTitleBar>
              <div className={`cluster${phase === "recording" ? " recording" : ""}`}>
                {phase !== "idle" && <span className="live tab-num"><i className="lamp" />{mmss(elapsed)}</span>}
                <button type="button" className="primary" onClick={toggleRec} disabled={!props.ready || phase === "writing"}
                  title={phase === "recording" ? osKeys("Stop (⌘R)") : props.ready ? osKeys("Record note (⌘R)") : props.loading ? "Loading the speech model" : "No speech model"}>
                  {phase === "recording" ? <Square className="i" aria-hidden /> : <Mic className="i" aria-hidden />}
                  <span>{phase === "recording" ? "Stop" : phase === "writing" ? "Writing…" : props.loading && !props.ready ? "Loading…" : "Record note"}</span>
                </button>
              </div>
            </InTitleBar>
          )}

          {alert && (
            <div className="alert" role="alert">
              <Mascot mood={alert.mood} />
              <div><b>{alert.title}</b><span>{alert.text}</span></div>
              <div className="acts">
                {alert.details && <button className="btn" type="button" onClick={() => navigator.clipboard.writeText(alert.details!)}>Copy details</button>}
                <button className="btn outline" type="button" onClick={() => setAlert(null)}>Dismiss</button>
              </div>
            </div>
          )}

          <div className="notes" aria-live="polite">
            {busy && (
              <article className="note rec">
                <p className="note-text">{live?.text || (phase === "recording" ? "Listening…" : "Writing…")}</p>
                {phase === "recording" && <Meter level={meter.level} />}
                <div className="row"><span className="stat"><Mic className="i" aria-hidden />{phase === "recording" ? osKeys("Talk as long as you like. Words appear at each pause. Esc or ⌘R stops.") : "Finishing the last words…"}</span></div>
              </article>
            )}
            {notice && (
              <div className="notice" role="status">
                <span>{notice.text}</span>
                {notice.undo && <button className="btn" type="button" onClick={undo}>Undo</button>}
              </div>
            )}
            {groups.map((g) => (
              <section key={g.label} className="notes" aria-label={g.label}>
                <h3 className="day">{g.label}</h3>
                {g.items.map((n) => (
                  <NoteCard
                    key={n.id}
                    note={n}
                    ready={props.ready}
                    canSpeak={canSpeak}
                    reading={reading}
                    flash={flash?.id === n.id ? flash.text : undefined}
                    autoFocus={focusId === n.id}
                    onText={(text) => setNotes((ns) => ns.map((x) => (x.id === n.id ? { ...x, text } : x)))}
                    onBlurEmpty={() => remove(n, false)}
                    onRead={() => read(n)}
                    onCopy={() => copy(n)}
                    playing={playing}
                    onPlay={() => play(n)}
                    onSave={() => saveWav(n)}
                    onDelete={() => remove(n, true)}
                  />
                ))}
              </section>
            ))}
            {empty && (
              <div className="notes-empty">
                <Mascot mood="idle" />
                <b>No notes yet</b>
                <span>Press Record note and talk, or {osKeys("⌘N")} to type one.</span>
              </div>
            )}
          </div>
    </div>
  );
}
