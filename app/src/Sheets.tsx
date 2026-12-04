// First-use sheets (P10.7, D30): asked the first time each thing is needed, not in the first run.
// A reading voice on the first Read aloud; the system-audio test and the calendar before the first meeting.
import { useEffect, useMemo, useRef, useState } from "react";
import { emit } from "@tauri-apps/api/event";
import { Play, Square } from "./icons";
import * as api from "./api";
import { DownloadRow } from "./Downloads";
import { Mascot } from "./Mascot";
import { Meter } from "./Meter";
import { setSetting, useModels, useSetting } from "./prefs";
import { HERE, MAC, YOURS } from "./platform";

/** Asks before something that can't be undone (review #2). The red button repeats the action. */
export function ConfirmSheet({ title, body, action, onConfirm, onCancel }: { title: string; body: string; action: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="scrim" onMouseDown={onCancel}>
      <div className="dialog" role="alertdialog" aria-label={title} onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } }}>
        <div className="sheet-head"><Mascot mood="worried" /><div><h3>{title}</h3><p>{body}</p></div></div>
        <div className="acts">
          <button className="btn outline" type="button" autoFocus onClick={onCancel}>Cancel</button>
          <button className="btn danger" type="button" onClick={onConfirm}>{action}</button>
        </div>
      </div>
    </div>
  );
}

/** Bundled 4-second samples (P2.7). Other voices can be heard after they download. */
const SAMPLES: Record<string, string> = { "pocket-tts/bria": "/samples/pocket-tts-bria.m4a", "pocket-tts/juniper": "/samples/pocket-tts-juniper.m4a", "pocket-tts/arlo": "/samples/pocket-tts-arlo.m4a" };

/** The voice's engine without repeating the voice or its language: "Piper Priyamvada (Hindi)" is "Piper". */
const family = (model: string, voice: string) => model.replace(/\s*\(.*\)$/, "").replace(voice, "").replace(/\s+/g, " ").trim() || model;

/** Pick a reading voice: select one (its sample plays), then Use downloads it once and loads it. */
export function VoiceSheet({ onClose, onReady }: { onClose: () => void; onReady: (voice: string) => void }) {
  const models = useModels();
  const [langs] = useSetting<string[]>("languages", ["en"]);
  const [sel, setSel] = useState<{ id: string; voice: string; name: string } | null>(null);
  const [pick, setPick] = useState<{ id: string; voice: string } | null>(null);
  const [sample, setSample] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  const cat = models.state?.catalog;
  const choices = useMemo(() => {
    if (!cat) return [];
    // A few voices for each language you speak, in your order, then English.
    const all = cat.models.filter((m) => m.role === "voice").flatMap((m) => m.voices.map((v) => ({ m, v, lang: v.lang ?? m.languages[0] })));
    return [...new Set([...langs, "en"])].flatMap((l) => all.filter((x) => x.lang === l).slice(0, langs.length > 1 ? 4 : 8));
  }, [cat, langs]);
  // The first voice with a sample is selected to start with.
  useEffect(() => {
    if (sel || !choices.length) return;
    const c = choices.find((x) => SAMPLES[`${x.m.id}/${x.v.name.toLowerCase()}`]) ?? choices[0];
    setSel({ id: c.m.id, voice: c.v.name.toLowerCase(), name: c.v.name });
  }, [choices, sel]);
  const installed = !!pick && models.isInstalled(pick.id);
  useEffect(() => {
    if (!installed || !pick) return;
    (async () => {
      try {
        const loaded = await api.useModel(pick.id);
        await setSetting("voice_model", pick.id);
        await setSetting("voice", pick.voice);
        await emit("models-loaded", loaded);
        onReady(pick.voice);
      } catch (e) { setError(api.message(e)); }
    })();
  }, [installed]); // eslint-disable-line react-hooks/exhaustive-deps
  const select = (id: string, voice: string, name: string) => {
    setSel({ id, voice, name });
    const key = `${id}/${voice}`;
    if (SAMPLES[key] && sample !== key) play(key);
  };
  const use = () => {
    if (!sel) return;
    if (pick && pick.id !== sel.id && !models.isInstalled(pick.id)) api.cancelDownload(pick.id);
    setPick({ id: sel.id, voice: sel.voice });
    if (!models.isInstalled(sel.id)) api.downloadModel(sel.id).catch((e) => setError(api.message(e)));
  };
  const play = (key: string) => {
    audio.current?.pause();
    if (sample === key) { setSample(null); return; }
    audio.current = new Audio(SAMPLES[key]);
    audio.current.onended = () => setSample(null);
    audio.current.play().catch(() => setSample(null));
    setSample(key);
  };
  const p = pick ? models.progress[pick.id] : undefined;
  // The keyboard starts on the chosen voice; arrows move through the voices as in any radio group.
  const group = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!sel || focused.current) return;
    focused.current = true;
    group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  }, [sel]);
  const arrow = (e: { key: string; preventDefault: () => void }, i: number) => {
    const d = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d || !choices.length) return;
    e.preventDefault();
    const n = (i + d + choices.length) % choices.length, c = choices[n];
    select(c.m.id, c.v.name.toLowerCase(), c.v.name);
    (group.current?.children[n] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="dialog wide" role="dialog" aria-label="Pick a voice to read with" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
        <div className="sheet-head"><Mascot mood="happy" /><div><h3>Pick a voice to read with</h3><p>Listen to a few, then use one. It downloads once and reads on {HERE}.</p></div></div>
        <div className="voices" role="radiogroup" aria-label="Voice" ref={group}>
          {choices.map(({ m, v }, i) => {
            const key = `${m.id}/${v.name.toLowerCase()}`;
            const on = sel?.id === m.id && sel.voice === v.name.toLowerCase();
            return (
              <div key={key} className="voice" role="radio" tabIndex={on || (!sel && i === 0) ? 0 : -1} aria-checked={on}
                onClick={() => select(m.id, v.name.toLowerCase(), v.name)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(m.id, v.name.toLowerCase(), v.name); } else arrow(e, i); }}>
                <button className="play" type="button" tabIndex={-1} disabled={!SAMPLES[key]} aria-label={`${sample === key ? "Stop" : "Play"} a sample of ${v.name}`} title={SAMPLES[key] ? "Play a sample" : "Plays after download"}
                  onClick={(e) => { e.stopPropagation(); play(key); }}>
                  {sample === key ? <Square size={14} aria-hidden /> : <Play size={14} aria-hidden />}
                </button>
                <span className="nm">{v.name}</span>
                <span className="meta">{api.langName(v.lang ?? m.languages[0])}, {family(m.name, v.name)}{SAMPLES[key] ? "" : ". Plays after download"}</span>
              </div>
            );
          })}
        </div>
        {pick && !installed && p && <DownloadRow p={p} name={models.entry(pick.id)?.name ?? ""} />}
        {error && <p className="hint" role="alert">{error}</p>}
        <div className="acts">
          <button className="btn outline" type="button" onClick={onClose}>Not now</button>
          <button className="btn primary" type="button" disabled={!sel || !!pick} onClick={use}>{pick ? "Getting it ready…" : sel ? `Use ${sel.name}` : "Use"}</button>
        </div>
      </div>
    </div>
  );
}

/** Before the first meeting: hear the computer's sound once, then offer the calendar. */
export function MeetingSheet({ onClose, onStart }: { onClose: () => void; onStart: () => void }) {
  const [step, setStep] = useState<"sound" | "calendar">("sound");
  const [testing, setTesting] = useState(false);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState<boolean | null>(null);
  const [cal, setCal] = useState<api.CalendarState | null>(null);
  useEffect(() => { api.calendarState().then(setCal).catch(() => {}); return () => { api.stopMonitor().catch(() => {}); }; }, []);
  const test = async () => {
    setTesting(true);
    setHeard(null);
    const run = api.monitor("system", setLevel);
    setTimeout(() => api.stopMonitor(), 4000);
    const h = await run.catch(() => false);
    setTesting(false);
    setLevel(0);
    setHeard(h);
    if (h) setSetting("system_audio_heard", Date.now());
  };
  const done = async () => { await setSetting("meeting_setup_done", true); onStart(); };
  const canConnect = cal && cal.status !== "unavailable" && cal.status !== "denied" && !(cal.status === "authorized" && cal.on);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-label="Before your first meeting" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
        {step === "sound" ? (
          <>
            <div className="sheet-head"><Mascot mood={testing ? "listening" : heard ? "happy" : "idle"} /><div><h3>First, a sound check for calls</h3><p>Play something on {YOURS}, like a video, then press Test.{MAC && " macOS asks once to let Bingsu record what your Mac plays."}</p></div></div>
            <div className="sheet-test">
              <span className="meter-sm"><Meter level={level} /></span>
              <span className="hint" role="status">{testing ? "Listening…" : heard ? "Heard it. The other side of calls will be in the transcript." : heard === false ? "Nothing came through. Turn the volume up and test again." : ""}</span>
              <button className={`btn${heard ? "" : " primary"}`} type="button" autoFocus disabled={testing} onClick={test}>Test</button>
            </div>
            <div className="acts">
              <button className="btn outline" type="button" onClick={onClose}>Cancel</button>
              <button className={`btn${heard ? " primary" : ""}`} type="button" disabled={testing} onClick={() => (canConnect ? setStep("calendar") : done())}>{heard ? "Continue" : "Record anyway"}</button>
            </div>
          </>
        ) : (
          <>
            <div className="sheet-head"><Mascot mood="idle" /><div><h3>Name meetings from your calendar?</h3><p>Recordings get their event's name and who was there. Bingsu only reads your calendar.</p></div></div>
            <div className="acts">
              <button className="btn outline" type="button" onClick={done}>Not now</button>
              <button className="btn primary" type="button" autoFocus onClick={async () => { await api.calendarConnect().catch(() => {}); done(); }}>Connect calendar</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
