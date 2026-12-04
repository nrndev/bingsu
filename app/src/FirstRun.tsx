// The first run (D38): three screens in Yogurt's layout, its words on the left in fixed places and a
// picture of the step on the right. The opening asks your name and shows your languages; then the
// microphone and Accessibility, where the mascot hears you; then you try the hotkey, and the same
// screen says you're set, with your speed. The speech model is picked for you and downloads from the
// opening on. Help's tour plays the opening and Try it only. The voice check (Settings, ⌘K) uses the same layout.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { Check, ChevronRight, Download, Keyboard, Lock, Mic, Square } from "./icons";
import * as api from "./api";
import { Mascot, type Mood } from "./Mascot";
import { Meter, useMeter } from "./Meter";
import { pickFor } from "./picks";
import { ACTIVE, getSetting, setSetting, useModels } from "./prefs";
import { comboFrom } from "./Settings";
import { HERE, MAC, SETTINGS_APP, TRAY, YOURS, keys as macKeys, privacyUrl, type Privacy } from "./platform";

const POPULAR = ["en", "hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa", "ur", "es", "fr", "de", "pt", "it", "zh", "ja", "ko", "ar", "ru", "uk", "vi", "id"];
const settingsPane = (pane: Privacy) => { const u = privacyUrl(pane); if (u) openUrl(u).catch(() => {}); };
const LINE = { who: "Priya", them: "Are we still on for 3?", say: "Yes, see you at three. I'll bring the slides." };

const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
type Models = ReturnType<typeof useModels>;
type MicStatus = Awaited<ReturnType<typeof api.micStatus>>;
type PillEvent = { state: "listening" | "writing" | "done" | "faint" | "error" | "hidden"; level: number; secs: number; text: string | null };

export function FirstRun({ onDone, tour = false }: { onDone: () => void; tour?: boolean }) {
  const models = useModels();
  const flow = tour ? (["hello", "try"] as const) : (["hello", "perms", "try"] as const);
  const [i, setI] = useState(0);
  const [name, setName] = useState("");
  const [langs, setLangs] = useState<string[]>([]);
  const [speech, setSpeech] = useState<string | null>(null);
  // Quitting midway picks up at the same screen.
  useEffect(() => {
    (async () => {
      const os = navigator.language.slice(0, 2).toLowerCase();
      setLangs(await getSetting<string[]>("languages", [os || "en"]));
      setSpeech(await getSetting<string | null>(tour ? "speech_model" : "speech_model_pick", null));
      setName((await getSetting<string | null>("name", null)) ?? (await api.accountName().catch(() => "")));
      if (!tour) { const at = await getSetting<number>("setup_step", 0); if (at > 0 && at < 3) setI(at); }
    })();
  }, [tour]);
  const go = (n: number) => { setI(n); if (!tour) setSetting("setup_step", n); };
  const cat = models.state?.catalog;
  // The model that hears every language you picked; it downloads as you leave the opening.
  const choose = () => {
    if (!cat || !langs.length) return;
    const id = pickFor(cat, langs).recommended;
    if (speech && speech !== id && !models.isInstalled(speech)) api.cancelDownload(speech);
    setSpeech(id);
    setSetting("speech_model_pick", id);
    if (!models.isInstalled(id)) api.downloadModel(id);
  };
  const finish = async () => {
    if (!tour) {
      await setSetting("speech_model", speech);
      await setSetting("setup_done", true);
      await setSetting("setup_step", 0);
    }
    onDone();
  };
  const step = flow[i];
  const foot = <Foot n={i} total={flow.length} speech={tour ? null : speech} models={models} />;
  return (
    <div className="ob-win">
      <div className="ob-drag" data-tauri-drag-region />
      {step === "hello" && (
        <Hello tour={tour} name={name} setName={setName} langs={langs} setLangs={setLangs} cat={cat}
          onGo={() => { if (!tour) { setSetting("name", name.trim()); setSetting("languages", langs); choose(); } go(1); }} />
      )}
      {step === "perms" && <Perms name={name.trim()} foot={foot} onNext={() => go(2)} />}
      {step === "try" && <TryIt name={name.trim()} speech={speech} ready={tour || (!!speech && models.isInstalled(speech))} models={models} foot={foot} onDone={finish} />}
    </div>
  );
}

/** Every screen after the opening: the words in the same places, the picture beside them. */
function Layout(p: { title: string; text: string; extra?: ReactNode; actions: ReactNode; note?: ReactNode; art: ReactNode; artKey: string; foot: ReactNode }) {
  return (
    <div className="ob">
      <div className="ob-side">
        <div className="ob-brand"><span className="slot"><Mascot mood="idle" /></span><span className="word">bingsu</span></div>
        <div className="ob-main">
          <div className="ob-copy" key={p.title}>
            <h1 className="ob-title"><span>{p.title}</span></h1>
            <p className="ob-text">{p.text}</p>
            {p.extra}
            <div className="ob-actions">{p.actions}</div>
            <div className="ob-note">{p.note}</div>
          </div>
        </div>
        {p.foot}
      </div>
      <div className="ob-stage"><div className="ob-art" key={p.artKey}>{p.art}</div></div>
    </div>
  );
}

/** A quiet bar of steps, and the speech model's download beside it. */
function Foot({ n, total, speech, models }: { n: number; total: number; speech: string | null; models: Models }) {
  const p = speech ? models.progress[speech] : undefined;
  const ready = !!speech && models.isInstalled(speech);
  return (
    <div className="ob-foot">
      <div className="ob-steps" role="img" aria-label={`Step ${n + 1} of ${total}`}>{Array.from({ length: total }, (_, k) => <span key={k} className={k < n ? "done" : k === n ? "on" : ""} />)}</div>
      {ready ? <span className="ob-dl ok"><Check className="i" aria-hidden />Transcription ready</span>
        : p && (ACTIVE.has(p.state) || p.state === "paused") ? <span className="ob-dl"><Download className="i" aria-hidden />Downloading the transcription model · {Math.floor(p.done / 1e6)} of {api.mb(p.total)}</span>
        : <span />}
    </div>
  );
}

/** The opening: shaved ice falls, the bowl lands, Bingsu wakes up. Your name and languages, then go. */
function Hello(p: { tour: boolean; name: string; setName: (s: string) => void; langs: string[]; setLangs: (l: string[]) => void; cat: api.Catalog | undefined; onGo: () => void }) {
  const [mood, setMood] = useState<Mood>("sleepy");
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  useEffect(() => { const t = setTimeout(() => setMood("happy"), 1150); return () => clearTimeout(t); }, []);
  const all = useMemo(() => { const s = new Set(POPULAR); p.cat?.models.forEach((m) => m.languages.forEach((l) => s.add(l))); return [...s]; }, [p.cat]);
  const snow = useMemo(() => Array.from({ length: 60 }, () => ({ x: Math.random() * 100, s: 3 + Math.random() * 6, d: 5 + Math.random() * 6, w: -Math.random() * 8, dx: (Math.random() - 0.5) * 120, pink: Math.random() < 0.2 })), []);
  const toggle = (c: string) => p.setLangs(p.langs.includes(c) ? p.langs.filter((l) => l !== c) : [...p.langs, c]);
  return (
    <form className="hello" onSubmit={(e) => { e.preventDefault(); if (p.tour || p.langs.length) p.onGo(); }}>
      <div className="snow" aria-hidden="true">
        {snow.map((f, k) => <i key={k} style={{ "--x": `${f.x}%`, "--s": `${f.s}px`, "--d": `${f.d}s`, "--w": `${f.w}s`, "--dx": `${f.dx}px`, "--c": f.pink ? "#F6B9CC" : "#FFFFFF" } as CSSProperties} />)}
      </div>
      <div className="hero"><Mascot mood={mood} /></div>
      <h1>Just talk</h1>
      <p>Bingsu types what you say in any app, and writes down your notes and meetings. Everything stays on {YOURS}.</p>
      {!p.tour && (
        <div className="you">
          <label>Your name <input value={p.name} onChange={(e) => p.setName(e.target.value)} maxLength={40} spellCheck={false} aria-label="Your name" autoFocus /></label>
          <div className="lline">
            {p.langs.length ? <>Listening for <b>{and(p.langs.map(api.langName))}</b>. <button className="link" type="button" onClick={() => setOpen(!open)}>{open ? "Done" : "Change"}</button></> : "Pick at least one language."}
          </div>
          {open && (
            <div className="chips">
              <input className="field" placeholder={`Search ${all.length} languages`} value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search languages" />
              {[...p.langs, ...all.filter((l) => !p.langs.includes(l))].filter((l) => !q || api.langName(l).toLowerCase().includes(q.toLowerCase())).slice(0, q ? 40 : 18)
                .map((l) => <button key={l} type="button" aria-pressed={p.langs.includes(l)} onClick={() => toggle(l)}>{api.langName(l)}</button>)}
            </div>
          )}
        </div>
      )}
      <div className="go"><button className="btn primary" type="submit" disabled={!p.tour && !p.langs.length} autoFocus={p.tour}>{p.tour ? "Show me" : "Get started"}</button></div>
      {!p.tour && <div className="fine">Takes about two minutes.</div>}
    </form>
  );
}

/** Microphone and Accessibility as macOS has them now, checked every second and when the window comes back. */
function usePerms() {
  const [mic, setMic] = useState<MicStatus | null>(null);
  const [ax, setAx] = useState<boolean | null>(null);
  useEffect(() => {
    const check = () => { api.micStatus().then(setMic).catch(() => {}); api.accessibilityStatus().then(setAx).catch(() => {}); };
    check();
    const t = setInterval(check, 1000);
    window.addEventListener("focus", check);
    return () => { clearInterval(t); window.removeEventListener("focus", check); };
  }, []);
  return { mic, ax };
}
// Opening the mic for a moment is what makes macOS ask.
const askMic = () => { api.monitor("mic", () => {}).catch(() => {}); setTimeout(() => api.stopMonitor(), 1500); };
const PERM_ON = <span className="on"><Check className="i" aria-hidden />On</span>;

/** One permission with its fix beside it: the same row on the permissions screen and on Try it. */
function MicRow({ mic }: { mic: MicStatus | null }) {
  const on = mic === "authorized", off = mic === "denied" || mic === "restricted";
  return (
    <div className={`o-perm${on ? " done" : ""}`}>
      <span className="ico"><Mic className="i" aria-hidden /></span>
      <span className="t"><b>Microphone</b>{off ? `This was turned off before, so only ${SETTINGS_APP} can turn it on.` : "Hears your voice while you hold your shortcut."}</span>
      {on ? PERM_ON : off ? (privacyUrl("Privacy_Microphone") && <button className="btn" type="button" onClick={() => settingsPane("Privacy_Microphone")}>Open {SETTINGS_APP}</button>)
        : <button className="btn primary" type="button" onClick={askMic}>Allow</button>}
    </div>
  );
}
function AxRow({ ax, asked, primary, onAsk }: { ax: boolean | null; asked: boolean; primary: boolean; onAsk: () => void }) {
  return (
    <div className={`o-perm${ax ? " done" : ""}`}>
      <span className="ico"><Keyboard className="i" aria-hidden /></span>
      <span className="t"><b>Accessibility</b>Types your words where your cursor is, in any app.</span>
      {ax ? PERM_ON : asked ? <span className="wait">Checking</span>
        : <button className={`btn ${primary ? "primary" : "outline"}`} type="button" onClick={() => { onAsk(); api.askAccessibility(); }}>Allow</button>}
    </div>
  );
}

/** Microphone and Accessibility, checked every second. Once the mic is on, the mascot hears you. */
function Perms({ name, foot, onNext }: { name: string; foot: ReactNode; onNext: () => void }) {
  const { mic, ax } = usePerms();
  const [asked, setAsked] = useState(false);
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState(false);
  const [giggle, setGiggle] = useState(false);
  const talk = useRef(0);
  const micOn = mic === "authorized";
  // Listening, only on this screen and only once macOS allows it: the mascot leans in as you talk.
  useEffect(() => {
    if (!micOn) return;
    let live = true;
    api.monitor("mic", (l) => {
      if (!live) return;
      setLevel(l);
      if (l > 0.12 && ++talk.current > 8) setHeard((h) => { if (!h) { setGiggle(true); setTimeout(() => setGiggle(false), 1100); } return true; });
    }).catch(() => {});
    return () => { live = false; api.stopMonitor(); };
  }, [micOn]);
  // Only macOS asks before another app can be typed into.
  const both = micOn && (!MAC || !!ax);
  const away = asked && !ax;
  const mood: Mood = !micOn ? "sleepy" : giggle ? "giggle" : heard ? "happy" : level > 0.12 ? "listening" : "idle";
  return (
    <Layout
      title="Talk in any app" text={`Bingsu hears you through your microphone and types where your cursor is.${MAC ? " macOS asks you to allow both." : ""}`}
      extra={
        <div className="o-perms">
          <MicRow mic={mic} />
          {MAC && <AxRow ax={ax} asked={away} primary={micOn} onAsk={() => setAsked(true)} />}
        </div>
      }
      actions={both ? <button className="btn primary" type="button" autoFocus onClick={onNext}>Continue</button> : <button className="btn outline" type="button" onClick={onNext}>Not now</button>}
      note={away ? (
        <>
          <p className="ob-check">In Accessibility, find Bingsu and turn it on. Access is checked automatically.</p>
          <details className="ob-help">
            <summary>Still not working?</summary>
            <p>Not in the list? Click +, then choose Bingsu in Applications.</p>
            <p>If you turned access on and this stays open, quit Bingsu and open it again.</p>
            <button className="btn" type="button" onClick={() => settingsPane("Privacy_Accessibility")}>Open System Settings</button>
          </details>
        </>
      ) : null}
      artKey={away ? "settings" : "ear"}
      art={away ? <SettingsArt /> : (
        <>
          <div className="o-ear" style={{ "--lv": micOn ? level.toFixed(3) : 0 } as CSSProperties}><span className="ring r2" /><span className="ring" /><div className="face"><Mascot mood={mood} /></div></div>
          <span className="o-bubble">{!micOn ? "Zzz…" : heard ? `Hi${name ? `, ${name}` : ""}!` : "Say hi"}</span>
        </>
      )}
      foot={foot}
    />
  );
}

/** System Settings, drawn: where Accessibility's switch for Bingsu is. */
function SettingsArt() {
  const side: [string, string, boolean?][] = [["General", "#8E8E93"], ["Appearance", "#1D1D1F"], ["Accessibility", "#0A84FF"], ["Privacy & Security", "#5E5CE6", true], ["Notifications", "#FF3B30"]];
  return (
    <div className="o-settings">
      <div className="sb">{side.map(([n, c, o]) => <div key={n} className={o ? "on" : ""}><i style={{ "--c": c } as CSSProperties} />{n}</div>)}</div>
      <div className="pane">
        <h4>Accessibility</h4>
        <p>Allow the apps below to control your computer.</p>
        <div className="list">
          <div className="app"><i className="ai" style={{ "--c": "#8E8E93" } as CSSProperties} /><span>Script Editor</span><b className="sw on" /></div>
          <div className="app me"><span className="ai"><Mascot mood="idle" /></span><span>Bingsu</span><b className="sw" /></div>
          <div className="app"><i className="ai" style={{ "--c": "#3A3A3C" } as CSSProperties} /><span>Terminal</span><b className="sw" /></div>
        </div>
      </div>
    </div>
  );
}

/** Hold the hotkey and talk into the box, for real. Then the same screen says you're set, with your speed. */
function TryIt({ name, speech, ready, models, foot, onDone }: { name: string; speech: string | null; ready: boolean; models: Models; foot: ReactNode; onDone: () => void }) {
  const [loaded, setLoaded] = useState(false);
  const [hotkey, setHotkeyState] = useState("super+KeyB");
  const [capturing, setCapturing] = useState(false);
  const [state, setState] = useState<PillEvent["state"]>("hidden");
  const [secs, setSecs] = useState(0);
  const [coach, setCoach] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [result, setResult] = useState<{ words: number; secs: number } | null>(null);
  const [done, setDone] = useState(false);
  // A permission Try it found missing; its row appears under the message, with its fix.
  const { mic, ax } = usePerms();
  const [need, setNeed] = useState<"mic" | "ax" | null>(null);
  const [axAsked, setAxAsked] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const before = useRef("");
  const held = useRef(0);
  const meter = useMeter();
  useEffect(() => { api.hotkey().then(setHotkeyState).catch(() => {}); }, []);
  // Load the model as soon as it's on disk, so the hotkey uses it.
  useEffect(() => {
    if (!ready || !speech) return;
    api.useModel(speech).then(() => setLoaded(true)).catch((e) => setCoach(api.message(e)));
  }, [ready, speech]);
  useEffect(() => {
    const un = listen<PillEvent>("pill", (e) => {
      const p = e.payload;
      if (p.state === "hidden") return;
      setState(p.state);
      meter.push(p.state === "listening" ? p.level : 0);
      if (p.state === "listening") { setSecs(p.secs); held.current = p.secs; if (p.secs < 0.3) { setCoach(null); setNeed(null); before.current = box.current?.value ?? ""; } }
      if (p.state === "faint") setCoach("Bingsu didn't catch any words. Try again a little closer to the mic.");
      if (p.state === "error") {
        const deaf = !!p.text?.startsWith("Bingsu can't hear");
        setCoach(deaf ? "No sound reached Bingsu. Allow the microphone, then try again." : p.text);
        if (deaf) setNeed("mic");
      }
      if (p.state === "done") {
        // The words should land in the box. If they didn't, macOS isn't letting Bingsu type.
        setTimeout(() => {
          const now = box.current?.value ?? "";
          if (now !== before.current) { setResult({ words: Math.max(1, words(now) - words(before.current)), secs: Math.max(1, held.current) }); setDone(true); }
          else if (MAC) { setCoach("Bingsu heard you, but macOS won't let it type yet. The words are on your clipboard."); setNeed("ax"); }
          else setCoach("Bingsu heard you, but couldn't type here. The words are on your clipboard.");
        }, 600);
      }
    });
    return () => { un.then((f) => f()); };
  }, [meter]);
  useEffect(() => {
    if (!capturing) return;
    const onKey = async (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") { setCapturing(false); return; }
      const combo = comboFrom(e);
      if (!combo) return;
      setCapturing(false);
      try { await api.setHotkey(combo); setHotkeyState(combo); setCoach(null); } catch (err) { setCoach(api.message(err)); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing]);
  const keys = api.keycaps(hotkey);
  const kc = keys.join(MAC ? "" : "+");
  const shortcuts = <div className="ob-keys"><kbd>{kc}</kbd><span>Dictate in any app</span><kbd>{macKeys("⌘R")}</kbd><span>Record note</span><kbd>{macKeys("⇧⌘N")}</kbd><span>Record meeting</span></div>;
  const keyline = (
    <div className="o-keyline">
      {capturing ? <><span className="rec">Press your new shortcut…</span><button className="link" type="button" onClick={() => setCapturing(false)}>Cancel</button></>
        : <>Shortcut {keys.map((k, i) => <kbd key={i}>{k}</kbd>)}<button className="link" type="button" onClick={() => setCapturing(true)}>Change</button></>}
    </div>
  );
  if (done) {
    const wpm = result ? Math.round(result.words / (result.secs / 60)) : 0;
    const times = Math.max(1, Math.round(wpm / 40));
    // Skipped with a permission still off: say so, and that Home keeps the way to finish.
    const noMic = mic !== null && mic !== "authorized", noAx = MAC && ax === false;
    const left = !result && (noMic || noAx);
    const still = noMic && noAx ? "the microphone and Accessibility before it can type for you" : noMic ? "the microphone to hear you" : "Accessibility to type for you";
    return (
      <Layout
        title={`${left ? "Almost set" : "All set"}${name ? `, ${name}` : ""}`}
        text={result ? `${result.words} words in ${Math.round(result.secs)} seconds, about ${times}× faster than typing. Hold ${kc} in any app to start.`
          : left ? `Bingsu still needs ${still}. Home shows how to finish, whenever you're ready.` : `Bingsu lives in your ${TRAY}. Hold ${kc} in any app to start.`}
        actions={<>
          <button className="btn primary" type="button" autoFocus onClick={onDone}>Start using Bingsu</button>
          {result && <button className="ob-later" type="button" onClick={() => { setDone(false); setResult(null); setText(""); setState("hidden"); }}>Try again</button>}
        </>}
        note={shortcuts}
        artKey={result ? "result" : "desk"}
        art={result ? (
          <>
            <div className="o-result"><div><b>{result.words}</b>words</div><div><b>{wpm}</b>words a minute</div><div className="hot"><b>{times}×</b>faster than typing</div></div>
            <div className="o-big"><Mascot mood="happy" /></div>
            <span className="o-chip"><Lock className="i" aria-hidden />Everything stays on {YOURS}.</span>
            <Confetti />
          </>
        ) : !MAC ? (
          <><div className="o-big"><Mascot mood={left ? "idle" : "happy"} /></div><span className="o-chip"><Lock className="i" aria-hidden />Everything stays on {YOURS}.</span></>
        ) : (
          <div className="o-desk">
            <div className="o-menubar"><b />Finder<span className="sp" /><span className="glyph" /><span className="mb me"><Mascot mood={left ? "idle" : "happy"} /></span><span className="glyph" /><span>9:41</span></div>
            {/* The menu as built (dictate.rs create_tray). */}
            <div className="o-menu"><div className="dis">Ready</div><div className="dis">No meetings coming up</div><hr /><div className="on">Open Bingsu</div><div>Settings…<span>⌘,</span></div><hr /><div>Quit Bingsu<span>⌘Q</span></div></div>
          </div>
        )}
        foot={foot}
      />
    );
  }
  if (!ready) {
    const p = speech ? models.progress[speech] : undefined;
    const pct = p ? Math.floor((100 * p.done) / Math.max(p.total, 1)) : 0;
    return (
      <Layout
        title="Almost ready" text="Bingsu is downloading the transcription model. It works offline after this."
        extra={keyline}
        actions={<div className="ob-bar"><div className="track"><div className="fill" style={{ width: `${pct}%` }} /></div><p><span>Downloading the transcription model</span><span>{pct}%</span></p></div>}
        note={<button className="ob-later" type="button" onClick={() => setDone(true)}>Not now</button>}
        artKey="wait"
        art={<><div className="o-big"><Mascot mood="thinking" /></div><span className="o-chip"><Lock className="i" aria-hidden />Everything stays on {YOURS}.</span></>}
        foot={foot}
      />
    );
  }
  return (
    <Layout
      title="Hold to talk" text={`Hold ${kc}, say the line below, and let go. Bingsu types it where your cursor is.`}
      extra={keyline}
      actions={<button className="btn outline" type="button" onClick={() => setDone(true)}>Not now</button>}
      note={<>
        <span role="status">{state === "writing" ? "Writing…" : coach ?? (loaded ? "" : "Getting the model ready…")}</span>
        {need === "mic" && <div className="o-perms tight"><MicRow mic={mic} /></div>}
        {need === "ax" && <div className="o-perms tight"><AxRow ax={ax} asked={axAsked} primary onAsk={() => setAxAsked(true)} /></div>}
      </>}
      artKey="try"
      art={
        <>
          <div className="o-card o-chat">
            <div className="o-head"><span className="dots"><i /><i /><i /></span>Messages</div>
            <div className="o-body"><div className="o-msg"><small>{LINE.who}</small>{LINE.them}</div></div>
            <textarea ref={box} className={`o-field${state === "listening" ? " live" : ""}`} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={`Click here, hold ${kc} and speak`} aria-label="Try dictation here" />
          </div>
          <div className="o-say">Say: <b>“{LINE.say}”</b></div>
          {state === "listening"
            ? <span className="o-pill"><Mascot mood="listening" /><Meter level={meter.level} /><span>0:{String(Math.floor(secs)).padStart(2, "0")}</span></span>
            : state === "writing" ? <span className="o-pill"><Mascot mood="thinking" /><span>Writing…</span></span>
            : <span className="o-chip"><Keyboard className="i" aria-hidden />Hold {kc} in the box above</span>}
        </>
      }
      foot={foot}
    />
  );
}

/** Strawberries and shaved ice, once, from the middle of the picture. Nothing under reduced motion (CSS). */
function Confetti() {
  const bits = useMemo(() => Array.from({ length: 60 }, (_, k) => {
    const a = Math.random() * Math.PI * 2, d = 140 + Math.random() * 220;
    return { k, berry: k % 9 === 0, s: 5 + Math.random() * 6, round: Math.random() < 0.5, c: ["#C92A62", "#FF8FB3", "#FFFFFF", "#F6D3DF", "#DE4A80"][k % 5],
      tx: `${Math.cos(a) * d}px`, ty: `${Math.sin(a) * d + 160}px`, r: `${Math.random() * 540}deg`, t: `${1400 + Math.random() * 900}ms` };
  }), []);
  return (
    <div className="confetti" aria-hidden="true">
      {bits.map((b) => <i key={b.k} style={{ "--s": b.berry ? "auto" : `${b.s}px`, "--r": b.round ? "50%" : "2px", "--c": b.berry ? "none" : b.c, "--tx": b.tx, "--ty": b.ty, "--rot": b.r, "--t": b.t } as CSSProperties}>{b.berry ? "🍓" : ""}</i>)}
    </div>
  );
}

/** Check your voice (P2.5), from Settings → Dictation or ⌘K: the first run's layout, the sentences on the right. */
export function VoiceCheckScreen({ onDone }: { onDone: () => void }) {
  const models = useModels();
  const [speech, setSpeech] = useState<string | null>(null);
  const [langs, setLangs] = useState<string[]>(["en"]);
  useEffect(() => {
    getSetting<string | null>("speech_model", null).then(setSpeech);
    getSetting<string[]>("languages", ["en"]).then(setLangs);
  }, []);
  const cat = models.state?.catalog;
  const picks = cat ? pickFor(cat, langs) : null;
  const ids = [speech, ...(picks ? [picks.recommended, picks.faster, picks.accurate] : [])].filter((x): x is string => !!x);
  const use = async (id: string) => { setSpeech(id); await api.useModel(id); await setSetting("speech_model", id); };

  const [sentences, setSentences] = useState<string[]>([]);
  const [phase, setPhase] = useState<"idle" | "quiet" | "reading" | "measuring" | "done">("idle");
  const [result, setResult] = useState<api.CheckResult | null>(null);
  const [tests, setTests] = useState<api.Accuracy[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const meter = useMeter();
  useEffect(() => { api.checkSentences().then(setSentences); }, []);
  const start = async () => {
    setError(null);
    setResult(null);
    setTests(null);
    try {
      await api.startRecording(meter.push, true);
      setPhase("quiet");
      setTimeout(() => setPhase((p) => (p === "quiet" ? "reading" : p)), 2000);
    } catch (e) {
      setError(api.message(e));
    }
  };
  const stop = async () => {
    setPhase("measuring");
    try {
      const r = await api.stopVoiceCheck();
      setResult(r);
      setPhase("done");
      const tried = [...new Set(ids)].filter(models.isInstalled);
      if (tried.length) setTests(await api.testModels(tried));
    } catch (e) {
      setError(api.message(e));
      setPhase("idle");
    } finally {
      meter.push(0);
    }
  };
  const busy = phase === "quiet" || phase === "reading";
  const best = tests?.length ? [...tests].sort((a, b) => a.errors - b.errors || a.rtf - b.rtf)[0] : null;
  const p = result?.profile;
  return (
    <div className="ob-win">
      <div className="ob-drag" data-tauri-drag-region />
      <Layout
        title="Check your voice"
        text="Stay quiet for two seconds, then read three sentences. Bingsu tunes itself to your voice and room, and tests which model hears you best."
        actions={<>
          {busy ? <button className="btn primary" type="button" onClick={stop} disabled={phase === "quiet"}><Square size={14} aria-hidden />Stop</button>
            : <button className="btn primary" type="button" onClick={start} disabled={phase === "measuring"}><Mic size={15} aria-hidden />{phase === "done" ? "Run again" : phase === "measuring" ? "Measuring…" : "Start"}</button>}
          <button className="btn outline" type="button" onClick={onDone} disabled={busy}>Done</button>
        </>}
        note={<div className="vc-note">
          {busy && <div className="vc-row"><Meter level={meter.level} /><span className="hint" role="status">{phase === "quiet" ? "Stay quiet for a moment…" : "Now read the three sentences."}</span></div>}
          {error && <p className="hint" role="alert">{error}</p>}
          {p && (
            <>
              <p className="vc-say"><b>{api.voiceWords(p)}</b></p>
              {result?.advice && <p className="hint" role="status">{result.advice}</p>}
              <details className="vc-nums">
                <summary><ChevronRight className="i" aria-hidden />The numbers</summary>
                <div className="results">
                  <div className="res"><span>Your voice</span><b>{Math.round(p.pitch_low)}–{Math.round(p.pitch_high)} Hz</b></div>
                  <div className="res"><span>Loudness</span><b>{Math.round(p.loudness_db)} dBFS</b></div>
                  <div className="res"><span>Room noise</span><b>{Math.round(p.noise_db)} dBFS</b></div>
                  <div className="res"><span>Pace</span><b>{p.pace.toFixed(1)} words a second, a {p.pause_secs.toFixed(1)} s wait at pauses</b></div>
                </div>
              </details>
            </>
          )}
          {best && (tests?.length ?? 0) > 1 && (
            <div className="best-note">
              <span>{models.entry(best.id)?.name} heard you best.</span>
              <button className="btn primary" type="button" onClick={() => use(best.id)}>Use it</button>
            </div>
          )}
          {phase === "done" && tests?.length === 0 && <p className="hint">Downloaded models will be tested here once they finish.</p>}
        </div>}
        artKey="voice"
        art={
          <div className="vc-card">
            <b>Read these aloud</b>
            <div className="sentences">
              {sentences.map((t, i) => <p key={i} className={phase === "reading" ? "now" : phase === "done" ? "done" : ""}>{t}</p>)}
            </div>
            {tests && tests.length > 0 && (
              <table className="test">
                <thead><tr><th>Model</th><th>Mistakes on your voice</th><th>Speed on {HERE}</th></tr></thead>
                <tbody>
                  {tests.map((t) => (
                    <tr key={t.id} className={t.id === best?.id ? "best" : ""}>
                      <td>{models.entry(t.id)?.name ?? t.id}</td>
                      <td>{t.errors} in {t.words} words</td>
                      <td>{(1 / Math.max(t.rtf, 0.001)).toFixed(0)}× real time</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        }
        foot={<div className="ob-foot" />}
      />
    </div>
  );
}
