// History (P10.3): every dictation made with the hotkey in other apps, with its audio, so you can hear
// it again, copy it again, or keep it as a note. Kept for 30 days unless you change it in Settings.
import { useCallback, useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Copy, NotebookPen, Pause, Play, Square, Trash2 } from "./icons";
import * as api from "./api";
import { Mascot } from "./Mascot";
import { useSetting } from "./prefs";
import { VoiceSheet } from "./Sheets";

const mmss = (secs: number) => api.clock(secs * 1000);
const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
function dayLabel(ms: number) {
  const d = new Date(ms), today = new Date();
  const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });
}

/** One audio element for a page: play a file, report where it is, stop. */
export function usePlayer() {
  const el = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<{ id: string; at: number } | null>(null);
  const stop = useCallback(() => { el.current?.pause(); setPlaying(null); }, []);
  const play = useCallback((id: string, path: string) => {
    el.current?.pause();
    const a = new Audio(convertFileSrc(path));
    el.current = a;
    a.ontimeupdate = () => setPlaying({ id, at: a.currentTime });
    a.onended = () => setPlaying(null);
    setPlaying({ id, at: 0 });
    return a.play().catch((e) => { setPlaying(null); throw e; });
  }, []);
  useEffect(() => () => el.current?.pause(), []);
  return { playing, play, stop };
}

export function HistoryPage({ active, onSettings, loaded }: { active: boolean; onSettings: () => void; loaded: api.Loaded | null }) {
  const [items, setItems] = useState<api.Dictation[] | null>(null);
  const [notice, setNotice] = useState<{ text: string; undo?: boolean } | null>(null);
  const noticeTimer = useRef(0);
  // A delete waits 5 s for Undo, as notes do. ponytail: quitting inside those 5 s keeps the dictation.
  const pending = useRef<{ d: api.Dictation; index: number; timer: number } | null>(null);
  const [keep] = useSetting<number>("keep_dictations", 30);
  const player = usePlayer();
  const load = useCallback(() => { api.dictationsList().then((all) => setItems(all.filter((x) => x.id !== pending.current?.d.id))).catch(() => setItems([])); }, []);
  useEffect(() => { if (active) load(); }, [active, load]);
  useEffect(() => {
    const u = listen("history-changed", load);
    return () => { u.then((f) => f()); };
  }, [load]);
  useEffect(() => { if (!active) player.stop(); }, [active, player]);
  const say = (text: string, undo = false) => {
    clearTimeout(noticeTimer.current);
    setNotice({ text, undo });
    noticeTimer.current = window.setTimeout(() => setNotice(null), undo ? 5000 : 2400);
  };
  const commit = () => {
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    clearTimeout(p.timer);
    api.dictationDelete(p.d.id).catch(() => {});
  };
  useEffect(() => commit, []); // eslint-disable-line react-hooks/exhaustive-deps

  const play = async (d: api.Dictation) => {
    if (player.playing?.id === d.id) return player.stop();
    const [path] = await api.audioPaths("dictation", d.id).catch(() => [] as string[]);
    if (!path) return say("This dictation's audio was deleted. The text stays.");
    player.play(d.id, path).catch((e) => say(api.message(e)));
  };
  const copy = async (d: api.Dictation) => { await navigator.clipboard.writeText(d.text); say("Copied"); };
  const toNote = async (d: api.Dictation) => { await api.dictationToNote(d.id); say("Saved as a note"); };
  // Read aloud, as on a note (review #35): the first time asks for a voice.
  const [voice, setVoice] = useSetting("voice", "bria");
  const [speed] = useSetting("speed", 1);
  const [reading, setReading] = useState<string | null>(null);
  const [voiceFor, setVoiceFor] = useState<api.Dictation | null>(null);
  useEffect(() => {
    const un = listen<{ state: string }>("speech", (e) => { if (e.payload.state === "ended") setReading(null); });
    return () => { un.then((f) => f()); };
  }, []);
  useEffect(() => { if (!active) { setReading(null); api.stopSpeaking().catch(() => {}); } }, [active]);
  const readWith = async (d: api.Dictation, v: string) => {
    player.stop();
    setReading(d.id);
    try { await api.speak(d.text, v, speed); } catch (e) { setReading(null); say(api.message(e)); }
  };
  const read = (d: api.Dictation) => {
    if (reading === d.id) { setReading(null); api.stopSpeaking().catch(() => {}); return; }
    if (!loaded?.voices.length) { setVoiceFor(d); return; }
    readWith(d, voice);
  };
  const remove = (d: api.Dictation) => {
    if (player.playing?.id === d.id) player.stop();
    commit();
    const index = (items ?? []).findIndex((x) => x.id === d.id);
    setItems((all) => (all ?? []).filter((x) => x.id !== d.id));
    pending.current = { d, index, timer: window.setTimeout(commit, 5000) };
    say("Dictation deleted.", true);
  };
  const undo = () => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    setItems((all) => { const a = [...(all ?? [])]; a.splice(Math.min(p.index, a.length), 0, p.d); return a; });
    setNotice(null);
  };

  const groups: { label: string; items: api.Dictation[] }[] = [];
  for (const d of items ?? []) {
    const label = dayLabel(d.created_at);
    if (groups.at(-1)?.label !== label) groups.push({ label, items: [] });
    groups.at(-1)!.items.push(d);
  }
  const kept = keep === 0 ? "Not kept" : keep < 0 ? "Kept until you delete them" : `Kept for ${keep} days`;

  return (
    <div className="content" hidden={!active}>
      <div className="bar">
        <h2 className="title">History</h2>
        <div className="end"><span className="kept">{kept}. <button className="link" type="button" onClick={onSettings}>Change</button></span></div>
      </div>
      <p className="page-sub">Everything you dictated into other apps with the shortcut.</p>
      {voiceFor && <VoiceSheet onClose={() => setVoiceFor(null)} onReady={(v) => { const d = voiceFor; setVoice(v); setVoiceFor(null); readWith(d, v); }} />}
      {notice && <div className="notice" role="status"><span>{notice.text}</span>{notice.undo && <button className="btn" type="button" onClick={undo}>Undo</button>}</div>}
      {items && !items.length && (
        <div className="notes-empty">
          <Mascot mood="idle" />
          <b>Nothing dictated yet</b>
          <span>{keep === 0 ? "History is off. Turn it on in Settings → Dictation." : "Hold your shortcut in any app and talk. What you say lands there, and a copy with its audio waits here."}</span>
        </div>
      )}
      {groups.map((g) => (
        <section key={g.label} className="hlist" aria-label={g.label}>
          <h3 className="day">{g.label}</h3>
          {g.items.map((d) => {
            const on = player.playing?.id === d.id;
            return (
              <article key={d.id} className="hrow">
                <p>{d.text}</p>
                <div className="acts">
                  <span className="stat tab-num">{time(d.created_at)}{d.app ? ` · ${d.app}` : ""}</span>
                  {d.has_audio && (
                    <button className={`playpill${on ? " on" : ""}`} type="button" onClick={() => play(d)} aria-label={on ? "Pause this dictation" : "Play this dictation"}>
                      {on ? <Pause className="i" aria-hidden /> : <Play className="i" aria-hidden />}
                      <span className="tab-num">{mmss(on ? Math.max(0, d.audio_secs - player.playing!.at) : d.audio_secs)}</span>
                      <i><b style={{ width: on ? `${Math.min(100, (player.playing!.at / Math.max(d.audio_secs, 0.1)) * 100)}%` : 0 }} /></i>
                    </button>
                  )}
                  <button className="btn" type="button" onClick={() => read(d)}>{reading === d.id ? <Square className="i" aria-hidden /> : <Play className="i" aria-hidden />}<span>{reading === d.id ? "Stop" : "Read aloud"}</span></button>
                  <button className="ghost" type="button" onClick={() => copy(d)} aria-label="Copy" title="Copy"><Copy className="i" aria-hidden /></button>
                  <button className="ghost" type="button" onClick={() => toNote(d)} aria-label="Save as note" title="Save as note"><NotebookPen className="i" aria-hidden /></button>
                  <button className="ghost" type="button" onClick={() => remove(d)} aria-label="Delete" title="Delete"><Trash2 className="i" aria-hidden /></button>
                </div>
              </article>
            );
          })}
        </section>
      ))}
    </div>
  );
}
