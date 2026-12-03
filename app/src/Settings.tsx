// Settings inside the main window (D33), like macOS System Settings: the sidebar lists ten sections
// under a search field, the page shows the chosen section's grouped panels, and rows with more inside
// drill into their own page with a back arrow. Changes apply at once.
import { getVersion } from "@tauri-apps/api/app";
import { emit } from "@tauri-apps/api/event";
import { appLocalDataDir, appLogDir } from "@tauri-apps/api/path";
import { openPath, openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import { disable as autostartOff, enable as autostartOn, isEnabled as autostartIsOn } from "@tauri-apps/plugin-autostart";
import { CalendarDays, Check, ChevronDown, ChevronLeft, ChevronRight, Cloud, Copy, Cpu, HardDrive, Info, Lock, Mic, Play, Plug, RefreshCw, Search as SearchIcon, Settings2, Sparkles, Users, X, type Icon as LucideIcon } from "./icons";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import appIcon from "../src-tauri/icons/128x128@2x.png";
import { pickFor } from "./picks";
import * as api from "./api";
import { DownloadRow } from "./Downloads";
import { ACTIVE, getSetting, useModels, useSetting } from "./prefs";
import { Mascot } from "./Mascot";
import { Meter } from "./Meter";
import { ConfirmSheet } from "./Sheets";
import { FILES, HERE, MAC, OS_NAME, SETTINGS_APP, TRAY, WINDOWS, YOURS, keys as osKeys, privacyUrl, type Privacy as PrivacyPane } from "./platform";

export type Tab = api.SettingsTab;
export const SECTIONS: { id: Tab; label: string; Icon: LucideIcon; words: string }[] = [
  { id: "general", label: "General", Icon: Settings2, words: "hotkey shortcut keys appearance theme dark light face mascot menu bar login languages read aloud voice speed" },
  { id: "dictation", label: "Dictation", Icon: Mic, words: "paste type copy pill microphone mic level voice check words spelling names history keep accessibility" },
  { id: "meetings", label: "Meetings", Icon: Users, words: "meeting note audio keep recordings system audio sound test calls" },
  { id: "calendar", label: "Calendar", Icon: CalendarDays, words: "calendar calendars events connect disconnect remind attendees" },
  { id: "models", label: "Models", Icon: Cpu, words: "speech voices notes model models download moonshine whisper parakeet disk" },
  { id: "ai", label: "AI", Icon: Sparkles, words: "ai answers summaries claude codex ollama lm studio gemma rescan" },
  { id: "apps", label: "AI apps", Icon: Plug, words: "ai apps mcp claude desktop cursor codex connect command" },
  { id: "privacy", label: "Privacy", Icon: Lock, words: "privacy permissions microphone accessibility system audio calendar notifications connects network" },
  { id: "storage", label: "Storage", Icon: HardDrive, words: "storage data folder finder space logs diagnostics delete everything" },
  { id: "about", label: "About", Icon: Info, words: "about version licence license credits thanks" },
];
export const isTab = (t: unknown): t is Tab => SECTIONS.some((x) => x.id === t);
const matches = (x: (typeof SECTIONS)[number], q: string) => !q.trim() || `${x.label} ${x.words}`.toLowerCase().includes(q.trim().toLowerCase());

/** What's typed in the search field: matching rows are highlighted. */
const Query = createContext("");
/** Opens a sub-page of the current section. */
const Drill = createContext<(key: string, title: string) => void>(() => {});
const useHit = (label: ReactNode) => {
  const q = useContext(Query).trim().toLowerCase();
  return !!q && typeof label === "string" && label.toLowerCase().includes(q);
};

/** The sidebar while Settings is open: back to the app, search, and the sections. */
export function SettingsNav({ tab, back, query, onQuery, onTab, onClose }: { tab: Tab; back: string; query: string; onQuery: (q: string) => void; onTab: (t: Tab) => void; onClose: () => void }) {
  const shown = SECTIONS.filter((x) => matches(x, query));
  // Typing jumps to the first matching section.
  useEffect(() => { if (query.trim() && shown.length && !shown.some((x) => x.id === tab)) onTab(shown[0].id); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="side-body set-nav">
      <button className="set-back" type="button" onClick={onClose} title={`Back to ${back} (Esc)`}><ChevronLeft className="i" aria-hidden /><span>{back}</span></button>
      <label className="field set-search"><SearchIcon className="i" aria-hidden /><input value={query} placeholder="Search" aria-label="Search settings" onChange={(e) => onQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); onQuery(""); } }} /></label>
      {shown.map(({ id, label, Icon }) => (
        <button key={id} className="nav" type="button" aria-current={tab === id ? "page" : undefined} onClick={() => onTab(id)}><Icon className="i" aria-hidden />{label}</button>
      ))}
      {!shown.length && <p className="set-none">No settings match.</p>}
    </div>
  );
}

/** The chosen section, or one of its sub-pages. Esc steps back: out of the sub-page, then out of Settings. */
type Sub = { key: string; title: string } | null;
/** The sub-page lives in App, so Back and Forward reach it (D34). */
export function SettingsPage({ tab, query, sub, onSub: setSub, onClose }: { tab: Tab; query: string; sub: Sub; onSub: (s: Sub) => void; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".scrim")) return;
      e.preventDefault();
      if (sub) setSub(null); else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [sub, onClose]);
  const section = SECTIONS.find((x) => x.id === tab)!;
  const body = sub ? (
    sub.key === "languages" ? <LanguagesEditor />
      : sub.key === "words" ? <WordsEditor />
      : sub.key === "setup" ? <AppsSetup />
      : sub.key.startsWith("model:") ? <ModelDetail id={sub.key.slice(6)} />
      : null
  ) : {
    general: <General />, dictation: <Dictation />, meetings: <MeetingsTab />, calendar: <CalendarGroup />, models: <Models />,
    ai: <AiSettings />, apps: <AppsSettings />, privacy: <Privacy />, storage: <Storage />, about: <About />,
  }[tab];
  return (
    <Query.Provider value={query}>
      <Drill.Provider value={(key, title) => setSub({ key, title })}>
        <div className="content set-page">
          <div className="set-head">
            {sub && <button className="set-up" type="button" aria-label={`Back to ${section.label}`} title="Back (Esc)" onClick={() => setSub(null)}><ChevronLeft className="i" aria-hidden />{section.label}</button>}
            <h2 className="title">{sub ? sub.title : section.label}</h2>
          </div>
          {body}
        </div>
      </Drill.Provider>
    </Query.Provider>
  );
}

// ---------- Parts ----------

function Group({ title, foot, children }: { title?: string; foot?: ReactNode; children: ReactNode }) {
  return (
    <section className="grp">
      {title && <h3>{title}</h3>}
      <div className="grp-box">{children}</div>
      {foot && <p className="grp-foot">{foot}</p>}
    </section>
  );
}

function Row({ label, sub, children, one, title, onClick }: { label: ReactNode; sub?: ReactNode; children?: ReactNode; one?: boolean; title?: string; onClick?: () => void }) {
  const hit = useHit(label);
  return (
    <div className={`srow${one ? " one" : ""}${hit ? " hit" : ""}${onClick ? " toggle" : ""}`} onClick={onClick}>
      <div><b>{label}</b>{sub && <span title={title}>{sub}</span>}</div>
      {children && <div className="ctl">{children}</div>}
    </div>
  );
}

/** A row with more inside: its value on the right, a chevron, and its own page on click. */
function DrillRow({ label, value, sub, to, title, tag }: { label: string; value?: ReactNode; sub?: ReactNode; to: string; title?: string; tag?: string }) {
  const open = useContext(Drill);
  const hit = useHit(label);
  return (
    <button className={`srow drill${hit ? " hit" : ""}`} type="button" onClick={() => open(to, title ?? label)}>
      <div><b>{label}{tag && <em className="rec-tag">{tag}</em>}</b>{sub && <span>{sub}</span>}</div>
      <div className="ctl">{value != null && <span className="stat">{value}</span>}<ChevronRight className="i chev" aria-hidden /></div>
    </button>
  );
}

function Switch({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  // The whole row toggles (review #8); a click on the switch bubbles up to it, so it counts once.
  return <Row label={label} onClick={() => onChange(!value)}><button className="tog" type="button" role="switch" aria-checked={value} aria-label={label} /></Row>;
}

function Menu<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <span className="chip sel">
      <select aria-label={label} value={String(value)} onChange={(e) => onChange(options.find(([v]) => String(v) === e.target.value)![0])}>
        {options.map(([v, text]) => <option key={String(v)} value={String(v)}>{text}</option>)}
      </select>
      <ChevronDown className="i" aria-hidden />
    </span>
  );
}

function Seg<T extends string>({ label, value, options, onChange, disabled }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: T[] }) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([v, text]) => <button key={v} type="button" aria-pressed={value === v} disabled={disabled?.includes(v)} onClick={() => onChange(v)}>{text}</button>)}</div>;
}

const Allowed = ({ text = "Allowed" }: { text?: string }) => <span className="ok-state"><Check className="i" aria-hidden />{text}</span>;
/** A permission that's on: the same dot and word as "Off" (D41), here and in Troubleshooting. */
const ON = <span className="pstate ok">On</span>;
const Level = ({ level }: { level: number }) => <span className="meter-sm"><Meter level={level} /></span>;

/** True while Bingsu is in front, so meters don't keep the mic open behind your back. */
function useFocused() {
  const [focused, setFocused] = useState(document.hasFocus());
  useEffect(() => {
    const on = () => setFocused(true), off = () => setFocused(false);
    window.addEventListener("focus", on);
    window.addEventListener("blur", off);
    return () => { window.removeEventListener("focus", on); window.removeEventListener("blur", off); };
  }, []);
  return focused;
}

/** A live level while `on`; `heard` is null until the monitor stops. */
function useMonitor(source: "mic" | "system", on: boolean, restartKey?: unknown) {
  const [level, setLevel] = useState(0);
  const [heard, setHeard] = useState<boolean | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    setHeard(null);
    api.monitor(source, (l) => { if (live) setLevel(l); }).then((h) => setHeard(h)).catch(() => setHeard(false));
    return () => { live = false; setLevel(0); api.stopMonitor().catch(() => {}); };
  }, [source, on, restartKey]);
  return { level, heard };
}

const KEEP: [number, string][] = [[-1, "Keep forever"], [30, "For 30 days"], [7, "For 7 days"], [0, "Don't keep"]];
/** Opens a permission's page; `privacyUrl` says whether this computer has one. */
const settingsUrl = (pane: PrivacyPane) => { const u = privacyUrl(pane); if (u) openUrl(u).catch(() => {}); };

// ---------- General ----------

/** Builds "ctrl+shift+Space" from a key press; null until a non-modifier key is pressed. */
export function comboFrom(e: KeyboardEvent): string | null {
  if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
  const mods = [e.ctrlKey && "ctrl", e.altKey && "alt", e.shiftKey && "shift", e.metaKey && "super"].filter(Boolean);
  if (!mods.length && !/^F\d+$/.test(e.code)) return null; // a bare letter would fire while you type
  return [...mods, e.code].join("+");
}

function Hotkey() {
  const [hotkey, setHotkeyState] = useState(MAC ? "super+KeyB" : "ctrl+shift+Space");
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { api.hotkey().then(setHotkeyState); }, []);
  useEffect(() => {
    if (!capturing) return;
    const onKey = async (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") { setCapturing(false); return; }
      const combo = comboFrom(e);
      if (!combo) return;
      setCapturing(false);
      try { await api.setHotkey(combo); setHotkeyState(combo); setError(null); } catch (err) { setError(api.message(err)); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing]);
  return (
    <div className="hk">
      <span className="keys big">{capturing ? <span className="hint">Press the keys</span> : api.keycaps(hotkey).map((k, i) => <kbd key={i}>{k}</kbd>)}</span>
      <div>
        <b>Your shortcut</b>
        <span role={error ? "alert" : undefined}>{error ?? (capturing ? "Hold the new keys together. Esc cancels." : hotkey === "super+KeyB" ? "Hold it in any app, talk, let go. While Bingsu runs, ⌘B dictates instead of making text bold; change it here if you miss Bold." : "Hold it in any app, talk, let go. The words land where your cursor is.")}</span>
      </div>
      <button className="btn" type="button" onClick={() => setCapturing((c) => !c)}>{capturing ? "Cancel" : "Change…"}</button>
    </div>
  );
}

function Languages() {
  const [langs] = useSetting<string[]>("languages", ["en"]);
  return (
    <Group foot="Bingsu recommends speech models that hear all of them.">
      <DrillRow label="Languages you speak" value={langs.map(api.langName).join(", ")} to="languages" />
    </Group>
  );
}

function LanguagesEditor() {
  const [langs, setLangs] = useSetting<string[]>("languages", ["en"]);
  const [query, setQuery] = useState("");
  const [more, setMore] = useState(false);
  const m = useModels();
  const all = useMemo(() => [...new Set((m.state?.catalog.models ?? []).filter((x) => x.role === "speech").flatMap((x) => x.languages))]
    .sort((a, b) => api.langName(a).localeCompare(api.langName(b))), [m.state]);
  // The speech model loads again, so one language is pinned and two or more are listened for.
  const reload = () => getSetting<string | null>("speech_model", null).then((id) => { if (id) return api.useModel(id); }).catch(() => {});
  const toggle = (code: string) => {
    if (langs.includes(code)) { if (langs.length > 1) { setLangs(langs.filter((l) => l !== code)); setTimeout(reload, 300); } }
    else { setLangs([...langs, code]); setTimeout(reload, 300); }
  };
  return (
    <Group foot="Pick every language you speak. At least one stays on.">
      <div className="srow one">
        <div>
          <label className="field"><SearchIcon size={15} aria-hidden /><input autoFocus placeholder={`Search ${all.length} languages`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search languages" /></label>
          <div className="langs">
            {[...langs, ...all.filter((l) => !langs.includes(l))]
              .filter((l) => !query || api.langName(l).toLowerCase().includes(query.toLowerCase()))
              .slice(0, more ? undefined : query ? 60 : 36)
              .map((l) => <button key={l} type="button" className="lang" aria-pressed={langs.includes(l)} onClick={() => toggle(l)}>{langs.includes(l) && <Check className="i" aria-hidden />}{api.langName(l)}</button>)}
          </div>
          {!query && !more && all.length > 36 && <button className="btn langs-more" type="button" onClick={() => setMore(true)}>Show all {all.length} languages</button>}
        </div>
      </div>
    </Group>
  );
}

function General() {
  const [theme, setTheme] = useSetting<"system" | "light" | "dark">("theme", "system");
  const [tray, setTray] = useSetting("show_tray", true);
  const [face, setFace] = useSetting("mascot", true);
  const [speed, setSpeed] = useSetting("speed", 1);
  const [voice, setVoice] = useSetting("voice", "");
  const [login, setLogin] = useState(false);
  const [loaded, setLoaded] = useState<api.Loaded | null>(null);
  useEffect(() => { autostartIsOn().then(setLogin).catch(() => {}); api.loadModels().then(setLoaded).catch(() => {}); }, []);
  return (
    <>
      <Hotkey />
      <Group foot={`The face appears in the pill, empty screens and errors. The ${TRAY} icon shows what Bingsu is doing and your next meeting.`}>
        <Row label="Appearance"><Seg label="Appearance" value={theme} options={[["system", "Auto"], ["light", "Light"], ["dark", "Dark"]]} onChange={setTheme} /></Row>
        <Switch label="The Bingsu face" value={face} onChange={setFace} />
        <Switch label={`Show in the ${TRAY}`} value={tray} onChange={(v) => { setTray(v); api.setTrayVisible(v); }} />
        <Switch label="Open at login" value={login} onChange={async (v) => { await (v ? autostartOn() : autostartOff()); setLogin(v); }} />
      </Group>
      <Languages />
      <Group title="Read aloud" foot={loaded?.voices.length ? `Read aloud plays through ${MAC ? "your Mac's" : "your computer's"} sound output.` : "The first time you press Read aloud on a note, Bingsu asks which voice to use."}>
        {loaded?.voices.length ? (
          <Row label="Voice">
            <button className="btn" type="button" onClick={() => api.speak("Hi, I'm Bingsu. This is how I read your notes.", voice || loaded.voices[0], speed).catch(() => {})}><Play className="i" aria-hidden />Hear it</button>
            <Menu label="Voice" value={loaded.voices.includes(voice) ? voice : loaded.voices[0]} options={loaded.voices.map((v): [string, string] => [v, api.cap(v)])} onChange={setVoice} />
          </Row>
        ) : <Row label="Voice" sub="None yet" />}
        {loaded?.has_speed && (
          <Row label="Speaking speed">
            <label className="slider" style={{ width: 220 }}>
              <input type="range" min={0.7} max={1.4} step={0.05} value={speed} onChange={(e) => setSpeed(+e.target.value)} aria-label="Speaking speed" />
              <span className="tab-num">{speed.toFixed(2).replace(/0$/, "")}×</span>
            </label>
          </Row>
        )}
      </Group>
    </>
  );
}

// ---------- Dictation ----------

/** What stops working while Accessibility is off; Dictation and Privacy say it the same way (review #39). */
const AX_OFF = "Bingsu can't paste or type into other apps, so dictation is copied for you to paste.";
const DELIVERY: [string, string][] = [["paste", "Paste"], ["type", "Type it"], ["copy", "Copy only"]];
const TONES: [string, string][] = [["spoken", "As spoken"], ["tidy", "Tidy"], ["formal", "Formal"], ["casual", "Casual"]];

/** P7.7 Your tone: per app, the AI on this computer tidies what you dictate. Off by default. */
function YourTone() {
  const [on, setOn] = useSetting("tone_on", false);
  const [tones, setTones] = useSetting<Record<string, string>>("tones", {});
  const [local, setLocal] = useState<boolean | null>(null);
  const [apps, setApps] = useState<string[]>([]);
  useEffect(() => {
    api.aiState().then((s) => setLocal(["own", "ollama", "lmstudio"].includes(s.choice ?? ""))).catch(() => setLocal(false));
    api.homeStats(Date.now() - 90 * 86_400_000).then((h) => {
      const count = new Map<string, number>();
      h.events.forEach((e) => { if (e.app) count.set(e.app, (count.get(e.app) ?? 0) + 1); });
      setApps([...count.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a).slice(0, 12));
    }).catch(() => {});
  }, []);
  return (
    <Group title="Your tone" foot={osKeys(`About a second after your words land, Bingsu swaps in the tidied version; ⌘Z brings yours back. Only with an AI on ${HERE}, so dictation never leaves it.`)}>
      <Switch label="Tidy what you dictate" value={on} onChange={setOn} />
      {on && local === false && <Row label={`Needs an AI on ${HERE}`} sub="Pick Bingsu's own model, Ollama or LM Studio in Settings → AI." />}
      {on && local && (apps.length
        ? apps.map((a) => <Row key={a} label={a}><Menu label={`Tone in ${a}`} value={tones[a] ?? "spoken"} options={TONES} onChange={(v) => setTones({ ...tones, [a]: v })} /></Row>)
        : <Row label="No apps yet" sub="Dictate into an app and it shows up here." />)}
    </Group>
  );
}

function Dictation() {
  const [delivery, setDelivery] = useSetting("delivery", "paste");
  const [pill, setPill] = useSetting("show_pill", true);
  const [words] = useSetting<string[]>("words", []);
  const [mic, setMic] = useSetting<string | null>("input_device", null);
  const [keep, setKeep] = useSetting("keep_dictations", 30);
  const [profile] = useSetting<api.Profile | null>("profile", null);
  // The voice check needs the mic and the whole window, so it waits for a meeting to finish.
  const [recording, setRecording] = useState(false);
  useEffect(() => { api.activeMeeting().then((m) => setRecording(!!m)).catch(() => {}); }, []);
  const [devices, setDevices] = useState<api.Devices | null>(null);
  const [trusted, setTrusted] = useState(true);
  const focused = useFocused();
  const { level } = useMonitor("mic", focused, mic);
  useEffect(() => { api.devices().then(setDevices); }, []);
  // Accessibility, checked live while you're here (P4.4).
  useEffect(() => {
    const check = () => api.accessibilityStatus().then(setTrusted).catch(() => {});
    check();
    const t = setInterval(check, 1500);
    return () => clearInterval(t);
  }, []);
  return (
    <>
      <Group foot={trusted ? "Paste is instant and puts your clipboard back. Type it suits apps that block paste." : "Paste and Type it come back when Accessibility is on."}>
        {!trusted && (
          <Row label="Accessibility" sub={AX_OFF}>
            <span className="pstate">Off</span>
            <button className="btn" type="button" onClick={() => settingsUrl("Privacy_Accessibility")}>Open {SETTINGS_APP}</button>
          </Row>
        )}
        <Row label="How text arrives"><Seg label="How text arrives" value={trusted ? delivery : "copy"} options={DELIVERY} disabled={trusted ? undefined : ["paste", "type"]} onChange={setDelivery} /></Row>
        <Switch label="Show the pill" value={pill} onChange={setPill} />
      </Group>
      <YourTone />
      <Group title="Listening">
        <Row label="Microphone">
          <Level level={level} />
          <Menu label="Microphone" value={mic ?? ""} onChange={(v) => setMic(v || null)}
            options={[["", `System default${devices?.default_input ? ` (${devices.default_input})` : ""}`], ...(devices?.inputs ?? []).map((d): [string, string] => [d, d])]} />
        </Row>
        <Row label="Your voice" sub={profile ? api.voiceWords(profile) : "Not checked yet. A short check tunes Bingsu to your voice and room."}
          title={profile ? `Room ${Math.round(profile.noise_db)} dBFS, voice ${Math.round(profile.pitch_low)}–${Math.round(profile.pitch_high)} Hz, ${profile.pace.toFixed(1)} words a second, ${profile.pause_secs.toFixed(1)} s at pauses` : undefined}>
          <button className="btn" type="button" disabled={recording} title={recording ? "Finish the meeting first" : undefined} onClick={() => emit("voice-recheck")}>{profile ? "Check again" : "Check now"}</button>
        </Row>
      </Group>
      <Group foot="Names and jargon spelled your way.">
        <DrillRow label="Your words" value={words.length ? `${words.length} ${words.length === 1 ? "word" : "words"}` : "None yet"} to="words" />
      </Group>
      <Group title="History" foot="The text and audio of what you dictate into other apps, so you can play it back or copy it again. Only on this Mac.">
        <Row label="Keep dictations"><Menu label="Keep dictations" value={keep} options={KEEP} onChange={setKeep} /></Row>
      </Group>
    </>
  );
}

function WordsEditor() {
  const [words, setWords] = useSetting<string[]>("words", []);
  const [draft, setDraft] = useState("");
  const addWord = () => {
    const w = draft.trim();
    if (w && !words.includes(w)) setWords([...words, w]);
    setDraft("");
  };
  return (
    <Group foot={words.length ? "A word that's one letter off becomes yours. Calendar attendees are added for you." : "No words yet. Add names and jargon, and Bingsu spells them your way."}>
      <div className="srow one">
        <div>
          <div className="wordchips">
            {words.map((w) => <span key={w} className="chip">{w}<button type="button" aria-label={`Remove ${w}`} onClick={() => setWords(words.filter((x) => x !== w))}><X size={12} aria-hidden /></button></span>)}
            <input autoFocus value={draft} placeholder="A name or a word, like Priya or Kubernetes" aria-label="Add a word" onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addWord(); } }} onBlur={addWord} />
          </div>
        </div>
      </div>
    </Group>
  );
}

// ---------- Meetings ----------

/** The computer's sound, by a short test: it plays nothing, it listens for what your Mac plays. */
function SystemAudioRow() {
  const [testing, setTesting] = useState(false);
  const [heardAt, setHeardAt] = useSetting<number | null>("system_audio_heard", null);
  const [missed, setMissed] = useState(false);
  const { level, heard } = useMonitor("system", testing);
  useEffect(() => {
    if (!testing) return;
    const t = setTimeout(() => setTesting(false), 4000);
    return () => clearTimeout(t);
  }, [testing]);
  useEffect(() => {
    if (heard === null || testing) return;
    if (heard) setHeardAt(Date.now());
    setMissed(!heard);
  }, [heard, testing]); // eslint-disable-line react-hooks/exhaustive-deps
  const when = heardAt && (new Date(heardAt).toDateString() === new Date().toDateString() ? "Heard today" : `Heard ${new Date(heardAt).toLocaleDateString([], { day: "numeric", month: "short" })}`);
  return (
    <Row label="System audio" sub={missed ? "Nothing heard. Play something, then test again." : undefined}>
      {testing ? <Level level={level} /> : when && !missed ? <Allowed text={when} /> : null}
      <button className="btn" type="button" disabled={testing} onClick={() => { setMissed(false); setTesting(true); }}>{testing ? "Listening…" : "Test"}</button>
    </Row>
  );
}

function CalendarGroup() {
  const [cal, setCal] = useState<api.CalendarState | null>(null);
  const [remind, setRemind] = useSetting("remind", true);
  const load = () => api.calendarState().then(setCal);
  useEffect(() => { load(); }, []);
  if (!cal) return null;
  if (cal.source === "link") return <CalendarLink cal={cal} reload={load} remind={remind} setRemind={setRemind} />;
  const on = cal.status === "authorized" && cal.on;
  const selected = new Set(cal.selected.length ? cal.selected : cal.calendars.map((c) => c.id));
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id); else next.add(id);
    api.calendarSelect([...next]).then(load);
  };
  return (
    <Group foot="Bingsu reads your calendars to name meetings and list who was there. It never changes them.">
      {cal.status === "unavailable" ? <Row label="Calendars on this Mac" sub="The calendar helper isn't in this build." />
        : !on ? (
          <Row label="Calendars on this Mac" sub={cal.status === "denied" ? "Calendar access is off in System Settings." : "Not connected"}>
            {cal.status === "denied" ? <button className="btn" type="button" onClick={() => settingsUrl("Privacy_Calendars")}>Open System Settings</button>
              : <button className="btn primary" type="button" onClick={() => api.calendarConnect().then(load)}>Connect calendar</button>}
          </Row>
        ) : (
          <>
            <div className="srow">
              <div>
                <b>Calendars on this Mac</b>
                <div className="checks">
                  {cal.calendars.map((c) => <label key={c.id}><input type="checkbox" checked={selected.has(c.id)} onChange={() => toggle(c.id)} /><i className="cal-dot" style={{ background: c.color }} />{c.title}</label>)}
                </div>
              </div>
              <div className="ctl" style={{ alignSelf: "start" }}><button className="btn" type="button" onClick={() => api.calendarDisconnect().then(load)}>Disconnect</button></div>
            </div>
            <Switch label="Ask to record when a meeting starts" value={remind} onChange={setRemind} />
          </>
        )}
    </Group>
  );
}

/** Windows and Linux (P8.2): a private iCal address. Bingsu checks it's a calendar, keeps it in the
 *  keychain and never shows it again. */
function CalendarLink({ cal, reload, remind, setRemind }: { cal: api.CalendarState; reload: () => void; remind: boolean; setRemind: (v: boolean) => void }) {
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try { await api.calendarLink(link.trim()); setLink(""); reload(); } catch (e) { setError(api.message(e)); } finally { setBusy(false); }
  };
  if (cal.status === "authorized" && cal.on) return (
    <Group foot="Bingsu reads your calendar when it opens and when you open Meetings, to name meetings and list who was there. It never changes it.">
      <Row label="Calendar link" sub="Connected. The address is kept in this computer's keychain.">
        <button className="btn" type="button" onClick={() => api.calendarDisconnect().then(reload)}>Disconnect</button>
      </Row>
      <Switch label="Ask to record when a meeting starts" value={remind} onChange={setRemind} />
    </Group>
  );
  return (
    <Group foot="The address stays on this computer. Anyone who has it can see your calendar, so keep it private.">
      <div className="srow one">
        <div>
          <b>Calendar link</b>
          <span>Paste your calendar's private iCal address. Google Calendar: Settings → your calendar → Secret address in iCal format. Outlook: Settings → Calendar → Shared calendars → Publish a calendar → ICS.</span>
          <form className="cal-link" onSubmit={(e) => { e.preventDefault(); if (link.trim()) add(); }}>
            <label className="field"><input value={link} placeholder="https://…/basic.ics" aria-label="Calendar address" spellCheck={false} autoComplete="off" onChange={(e) => { setLink(e.target.value); setError(null); }} /></label>
            <button className="btn primary" type="submit" disabled={busy || !link.trim()}>{busy ? "Checking…" : "Connect"}</button>
          </form>
          {error && <p className="hint" role="alert">{error}</p>}
        </div>
      </div>
    </Group>
  );
}

/** Call detection: offer to record when a call app takes the microphone, and stop when the call ends. */
function CallsGroup() {
  const [on, setOn] = useSetting("call_detect", true);
  const [supported, setSupported] = useState<boolean | null>(null);
  useEffect(() => { api.callState().then((s) => setSupported(s.supported)).catch(() => setSupported(false)); }, []);
  if (supported === null) return null;
  return (
    <Group title="Calls" foot={`Bingsu only looks at which apps are using the microphone: Zoom, Teams, Webex, ${MAC ? "FaceTime, " : ""}Slack, Discord, WhatsApp, and Meet, Teams or Zoom in a browser. It never records without asking. A recording made during a call stops by itself once the call app lets go of the microphone and both sides have been quiet for a minute.`}>
      {supported
        ? <Switch label="Ask to record when a call starts" value={on} onChange={setOn} />
        : <Row label="Ask to record when a call starts" sub={`${MAC ? "Needs macOS 14.2 or later." : "This computer doesn't say which apps use the microphone."} Calendar reminders still ask when a meeting starts.`} />}
    </Group>
  );
}

function MeetingsTab() {
  const [legacy] = useSetting("keep_audio", true);
  const [keepMeeting, setKeepMeeting] = useSetting<number | null>("keep_meeting_audio", null);
  const [keepNote, setKeepNote] = useSetting("keep_note_audio", -1);
  return (
    <>
      <Group title="Recordings" foot="Transcripts and notes always stay. A minute of audio takes about 2 MB, and a meeting's two tracks about 4 MB.">
        <Row label="Meeting audio"><Menu label="Keep meeting audio" value={keepMeeting ?? (legacy ? -1 : 0)} options={KEEP} onChange={setKeepMeeting} /></Row>
        <Row label="Note audio"><Menu label="Keep note audio" value={keepNote} options={KEEP} onChange={setKeepNote} /></Row>
      </Group>
      <Group title="The other side of calls" foot={`Bingsu records what ${YOURS} plays, so the other side of a call is in the transcript. Play something, then press Test.${MAC ? " macOS asks once." : ""}`}>
        <SystemAudioRow />
      </Group>
      <CallsGroup />
    </>
  );
}

// ---------- Models ----------

function Models() {
  const m = useModels();
  const [loaded, setLoaded] = useState<api.Loaded | null>(null);
  useEffect(() => { api.loadModels().then(setLoaded).catch(() => {}); }, []);
  const [role, setRole] = useState<"speech" | "voice" | "notes">("speech");
  const [llm, setLlm] = useState<api.LlmState | null>(null);
  useEffect(() => { api.llmState().then(setLlm).catch(() => {}); }, [m.state]);
  const [lang, setLang] = useState("all");
  const [all, setAll] = useState(false);
  const [mine] = useSetting<string[]>("languages", ["en"]);
  const matching = useMemo(() => (m.state?.catalog.models ?? []).filter((x) => (role === "notes" ? x.role === "engine" || x.role === "llm" : x.role === role && (lang === "all" || x.languages.includes(lang)))), [m.state, role, lang]);
  const yours = (x: api.Entry) => role === "notes" || lang !== "all" || m.isInstalled(x.id) || mine.some((l) => x.languages.includes(l));
  const rows = all ? matching : matching.filter(yours);
  const langs = useMemo(() => [...new Set((m.state?.catalog.models ?? []).filter((x) => x.role === role).flatMap((x) => x.languages))].sort((a, b) => api.langName(a).localeCompare(api.langName(b))), [m.state, role]);
  const inUse = (id: string) => id === loaded?.stt_id || id === loaded?.tts_id || (role === "notes" && !!llm?.ready && (id === llm.model_id || id.startsWith("llama-server-")));
  const used = m.state?.installed.reduce((n, i) => n + i.bytes_on_disk, 0) ?? 0;
  // The speech model that hears every language you speak, as the first run picks it.
  const recommended = m.state?.catalog && role === "speech" ? pickFor(m.state.catalog, mine).recommended : null;
  const free = m.state?.free_bytes ?? null;

  return (
    <>
      <div className="disk">
        <div className="disk-top"><b>Models use {api.mb(used)}</b>{free != null && <span>{api.mb(free)} free on this disk</span>}</div>
        {free != null && <div className="usage" aria-hidden><i style={{ width: `${Math.max(0.5, (used / (used + free)) * 100)}%`, background: "var(--accent)" }} /></div>}
      </div>
      <div className="filters">
        <Seg label="Model role" value={role} options={[["speech", "Speech"], ["voice", "Voices"], ["notes", "Notes"]]} onChange={setRole} />
        {role !== "notes" && <Menu label="Language" value={lang} options={[["all", "All languages"], ...langs.map((l): [string, string] => [l, api.langName(l)])]} onChange={setLang} />}
        {role === "speech" && <button className="btn" type="button" onClick={() => m.refresh()} title="Look for model folders you added yourself"><RefreshCw className="i" aria-hidden />Rescan</button>}
      </div>
      {role === "notes" && (
        <p className="grp-foot">Summaries and answers made on {HERE}. Download the engine and one notes model. {MAC ? "This Mac" : "This computer"} has {llm?.ram_gb ?? "?"} GB of memory, so {m.entry(llm?.recommended ?? "")?.name ?? "Gemma 4 E4B"} is the one to get.</p>
      )}
      <div className="grp-box">
        {rows.map((x) => {
          const p = m.progress[x.id];
          const busy = p && (ACTIVE.has(p.state) || p.state === "paused");
          const status = inUse(x.id) ? "In use" : busy ? `Downloading, ${Math.round((100 * p.done) / Math.max(p.total, 1))}%` : m.isInstalled(x.id) ? "Downloaded" : api.mb(x.bytes);
          return <DrillRow key={x.id} label={x.name} tag={x.id === recommended ? "Recommended" : undefined} sub={x.description} value={status} to={`model:${x.id}`} />;
        })}
        {role === "speech" && m.state?.own.map((o) => <DrillRow key={o.id} label={o.id} sub="Added by you, not graded" value={inUse(o.id) ? "In use" : "Downloaded"} to={`model:${o.id}`} />)}
      </div>
      {rows.length < matching.length && <button className="btn models-more" type="button" onClick={() => setAll(true)}>Show all {matching.length} {role === "voice" ? "voices" : "speech models"}</button>}
      {role === "speech" && <p className="grp-foot">Showing models for {mine.map(api.langName).join(" and ")}, and the ones you have. Add your own: drop a sherpa-onnx speech model folder into the models folder, then press Rescan.</p>}
    </>
  );
}

/** One model: what it is, how it does on your voice, and what you can do with it. */
function ModelDetail({ id }: { id: string }) {
  const m = useModels();
  const [loaded, setLoaded] = useState<api.Loaded | null>(null);
  const [llm, setLlm] = useState<api.LlmState | null>(null);
  useEffect(() => { api.loadModels().then(setLoaded).catch(() => {}); api.llmState().then(setLlm).catch(() => {}); }, [m.state]);
  const [accuracy] = useSetting<Record<string, api.Accuracy>>("accuracy", {});
  const [error, setError] = useState<string | null>(null);
  const [askDelete, setAskDelete] = useState(false);
  const x = m.entry(id);
  const own = m.state?.own.find((o) => o.id === id);
  const installed = m.state?.installed.find((i) => i.id === id);
  const p = m.progress[id];
  const busy = p && (ACTIVE.has(p.state) || p.state === "paused" || p.state === "error");
  const inUse = id === loaded?.stt_id || id === loaded?.tts_id || (!!llm?.ready && (id === llm.model_id || id.startsWith("llama-server-")));
  const run = (f: () => Promise<unknown>) => { setError(null); f().then(() => m.refresh()).catch((e) => setError(api.message(e))); };
  // Switching models here updates the rest of the app too.
  const use = () => run(async () => { const l = await api.useModel(id); setLoaded(l); await emit("models-loaded", l); });
  const acc = accuracy[id];
  if (!x && !own) return <p className="hint">Looking for this model…</p>;
  const have = !!installed || !!own;
  // A notes model this Mac can't run says so instead of offering a download that would fail (Yogurt #57).
  const short = x?.role === "llm" && llm && x.min_ram_gb && llm.ram_gb < x.min_ram_gb ? x.min_ram_gb : 0;
  return (
    <>
      {x && <p className="set-lede">{x.description}{x.note ? ` ${x.note}` : ""}</p>}
      <Group>
        <Row label="Status">
          {inUse ? <Allowed text="In use" /> : <span className="stat">{have ? "Downloaded" : busy ? "Downloading" : "Not downloaded"}</span>}
          {busy && p && <div style={{ width: 240 }}><DownloadRow p={p} name="" /></div>}
          {installed?.outdated && !busy && <button className="btn" type="button" onClick={() => run(() => api.updateModel(id))}>Update</button>}
          {short > 0 && <span className="stat">Needs {MAC ? "a Mac" : "a computer"} with {short} GB of memory; this one has {llm!.ram_gb} GB</span>}
          {have && !inUse && !short && <button className="btn primary" type="button" onClick={use}>Use</button>}
          {!have && !busy && x && !short && <button className="btn primary" type="button" onClick={() => run(() => api.downloadModel(id))}>Download {api.mb(x.bytes)}</button>}
        </Row>
        {have && (
          <Row label="Files">
            <button className="btn" type="button" onClick={() => revealItemInDir(`${m.state!.models_dir}/${id}`)}>Show in {FILES}</button>
            {installed && !inUse && <button className="btn outline danger-text" type="button" onClick={() => setAskDelete(true)}>Delete…</button>}
          </Row>
        )}
      </Group>
      {error && <p className="hint" role="alert">{error}</p>}
      {askDelete && <ConfirmSheet title={`Delete ${x?.name ?? id}?`} body={`You can download it again later${x ? ` (${api.mb(x.bytes)})` : ""}.`} action="Delete"
        onCancel={() => setAskDelete(false)} onConfirm={() => { setAskDelete(false); run(() => api.deleteModel(id)); }} />}
      <Group title="Details">
        <Row label="Languages"><span className="stat">{x ? (x.languages.length > 6 ? `${x.languages.length} languages` : x.languages.map(api.langName).join(", ")) : own!.family}</span></Row>
        {x && <Row label="Speed"><span className="stat">{x.speed}</span></Row>}
        {x && <Row label="Licence"><span className="stat">{x.license}</span></Row>}
        <Row label="Size"><span className="stat tab-num">{api.mb(installed?.bytes_on_disk ?? own?.bytes_on_disk ?? x?.bytes ?? 0)}</span></Row>
        {acc && <Row label="On your voice"><span className={`grade ${acc.errors === 0 ? "good" : acc.errors / acc.words < 0.1 ? "ok" : "poor"}`}><i />{acc.errors} {acc.errors === 1 ? "mistake" : "mistakes"} in {acc.words} words</span></Row>}
      </Group>
    </>
  );
}

// ---------- AI ----------

const AI_DESC: Record<api.AiOption["id"], string> = {
  own: "Works offline. Summaries write themselves after Finish.",
  claude: "Your Claude sign-in.",
  codex: "Your Codex sign-in.",
  lmstudio: "Its local server on port 1234. Works offline.",
  ollama: "Its local server on port 11434. Works offline.",
};
const AI_MISSING: Record<api.AiOption["id"], string> = {
  own: "Download the engine and a notes model in Models → Notes.",
  claude: "Not found. Install Claude Code, then press Rescan.",
  codex: "Not found. Install Codex, then press Rescan.",
  lmstudio: "Not running. Open LM Studio, start its server, then press Rescan.",
  ollama: "Not running. Open Ollama, then press Rescan.",
};

/** P9.2: what answers questions and writes summaries. */
function AiSettings() {
  const [st, setSt] = useState<api.AiState | null>(null);
  const [asking, setAsking] = useState<api.AiOption | null>(null);
  const [scanning, setScanning] = useState(false);
  const [model, setModel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const load = (rescan = false) => {
    setScanning(rescan);
    return api.aiState(rescan).then((s) => { setSt(s); setModel(s.model ?? ""); }).catch((e) => setError(api.message(e))).finally(() => setScanning(false));
  };
  useEffect(() => { load(); }, []);
  if (!st) return <p className="hint">Looking for AIs on {HERE}…</p>;
  const cur = api.currentAi(st);
  const use = (o: api.AiOption, m: string | null = null) => { setAsking(null); api.setAi(o.id, m).then(() => load()).catch((e) => setError(api.message(e))); };
  // Every switch to an online AI says what will be sent, to whom and when.
  const pick = (o: api.AiOption) => { if (o.found && o.id !== st.choice) (o.company ? setAsking(o) : use(o)); };
  const saveModel = (m: string) => { if (cur && m.trim() !== (st.model ?? "")) use(cur, m.trim() || null); };
  return (
    <section className="grp">
      <div className="grp-head">
        <h3>Answers and summaries from</h3>
        <button className="btn" type="button" disabled={scanning} onClick={() => load(true)} title="Bingsu looks in the usual install folders and asks your shell once"><RefreshCw className="i" aria-hidden />{scanning ? "Looking…" : "Rescan"}</button>
      </div>
      <div className="picks ai-picks" role="radiogroup" aria-label="Answers and summaries from">
        {st.options.map((o) => (
          <button key={o.id} className="pick" type="button" role="radio" aria-checked={o.id === st.choice} aria-disabled={!o.found} onClick={() => pick(o)}>
            <span className="radio" />
            <span className="body">
              <span className="kind">{o.company ? <><Cloud aria-hidden />Online, {o.company}</> : <><Lock aria-hidden />On {HERE}</>}</span>
              <span className="nm">{o.name}</span>
              <span className="desc">{o.found ? AI_DESC[o.id] : AI_MISSING[o.id]}</span>
            </span>
            <span className="size">{o.detail}</span>
          </button>
        ))}
      </div>
      {error && <p className="hint" role="alert">{error}</p>}
      {cur && cur.id !== "own" && (
        <div className="grp-box">
          <Row label="Model" sub={cur.models.length ? `What ${cur.name} has. The first one is used if you don't pick.` : `Blank uses ${cur.name}'s own setting. Or type a name, such as sonnet.`}>
            {cur.models.length ? (
              <Menu label="Model" value={st.model ?? ""} options={[["", cur.models[0]], ...cur.models.slice(1).map((m): [string, string] => [m, m])]} onChange={(v) => use(cur, v || null)} />
            ) : (
              <label className="field model"><input value={model} placeholder="Default" aria-label="Model" onChange={(e) => setModel(e.target.value)} onBlur={() => saveModel(model)} onKeyDown={(e) => { if (e.key === "Enter") saveModel(model); }} /></label>
            )}
          </Row>
        </div>
      )}
      <p className="grp-foot">
        {!cur ? "Pick an AI to answer questions and write summaries."
          : cur.company ? `${cur.name} sends what you ask about to ${cur.company}. Summaries go only when you press Summarize.`
          : `Answers and summaries are made on ${HERE}. Summaries write themselves after Finish.`}
      </p>
      {asking && (
        <div className="scrim" onMouseDown={() => setAsking(null)}>
          <div className="dialog" role="alertdialog" aria-label={`Use ${asking.name}`} onMouseDown={(e) => e.stopPropagation()}>
            <div className="sheet-head"><Mascot mood="idle" /><div><h3>Use {asking.name} for answers and summaries?</h3></div></div>
            <p>Ask sends your question and the matching excerpts to {asking.company} through {asking.name}. Summaries send the whole meeting, and only when you press Summarize.</p>
            <p>{asking.name} runs with its tools off, in an empty folder, and keeps nothing. You can switch back any time.</p>
            <div className="acts">
              <button className="btn outline" type="button" autoFocus onClick={() => setAsking(null)}>Cancel</button>
              <button className="btn primary" type="button" onClick={() => use(asking)}>Use {asking.name}</button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/** P9.6: a read-only connection for Claude, Codex, Cursor and other AI apps. Off by default. */
function AppsSettings() {
  const [st, setSt] = useState<api.AppsState | null>(null);
  useEffect(() => {
    const load = () => api.mcpState().then(setSt).catch(() => {});
    load();
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, []);
  if (!st) return null;
  return (
    <>
      <Group foot="Claude, Codex, Cursor and others on this Mac can read your meetings and notes, never emails, and can't change anything. They may send what they read to their own AI.">
        <Row label="Let AI apps read Bingsu" sub={!st.on ? "Off. An app that tries is told where to turn it on." : st.clients.length ? `Connected now: ${st.clients.join(", ")}` : "On. No apps connected yet."}>
          <button className="tog" type="button" role="switch" aria-checked={st.on} aria-label="Let AI apps read Bingsu" onClick={() => api.setAiApps(!st.on).then(() => setSt({ ...st, on: !st.on }))} />
        </Row>
      </Group>
      <Group>
        <DrillRow label="Add Bingsu to an app" sub="Claude Desktop, Claude Code, Codex, Cursor and others" to="setup" />
      </Group>
    </>
  );
}

function AppsSetup() {
  const [st, setSt] = useState<api.AppsState | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => { api.mcpState().then(setSt).catch(() => {}); }, []);
  if (!st) return null;
  const copy = (key: string, text: string) => navigator.clipboard.writeText(text).then(() => { setCopied(key); setTimeout(() => setCopied(null), 1600); });
  const exe = st.command.replace(/ --mcp$/, "");
  // A path with a space (a Windows user name like "Jane Doe") needs quotes in a terminal.
  const cmd = /\s/.test(exe) ? `"${exe}" --mcp` : st.command;
  const shell = MAC ? "Terminal" : WINDOWS ? "PowerShell" : "a terminal";
  const config = JSON.stringify({ mcpServers: { bingsu: { command: exe, args: ["--mcp"] } } }, null, 2);
  // Grey, like every action inside a row (D42).
  const CopyBtn = ({ k, text, label = "Copy" }: { k: string; text: string; label?: string }) => (
    <button className="btn" type="button" onClick={() => copy(k, text)}><Copy className="i" aria-hidden />{copied === k ? "Copied" : label}</button>
  );
  return (
    <>
      <Group foot="Every app gets the same command. If Bingsu is closed, it opens in the background.">
        <div className="srow"><div><b>The command</b></div><div className="ctl"><CopyBtn k="cmd" text={cmd} /></div><code className="cmd">{cmd}</code></div>
      </Group>
      <Group title="Apps">
        <Row label="Claude Desktop" sub="Settings → Developer → Edit Config. Paste Bingsu into the mcpServers list, then restart Claude."><CopyBtn k="desktop" text={config} label="Copy config" /></Row>
        <div className="srow"><div><b>Claude Code</b><span>Run this once in {shell}.</span></div><div className="ctl"><CopyBtn k="claude" text={`claude mcp add bingsu -- ${cmd}`} /></div><code className="cmd">claude mcp add bingsu -- {cmd}</code></div>
        <div className="srow"><div><b>Codex</b><span>Run this once in {shell}.</span></div><div className="ctl"><CopyBtn k="codex" text={`codex mcp add bingsu -- ${cmd}`} /></div><code className="cmd">codex mcp add bingsu -- {cmd}</code></div>
        <Row label="Cursor and others" sub="Add a local (stdio) MCP server named bingsu, and paste the command."><CopyBtn k="other" text={config} label="Copy config" /></Row>
      </Group>
    </>
  );
}

// ---------- Privacy ----------

const MIC_TEXT = { denied: "Off", restricted: `Blocked by ${MAC ? "your Mac's" : "this computer's"} settings`, notDetermined: "Not asked yet" } as const;

function Privacy() {
  const [mic, setMic] = useState<Awaited<ReturnType<typeof api.micStatus>> | null>(null);
  const [trusted, setTrusted] = useState<boolean | null>(null);
  const [cal, setCal] = useState<api.CalendarState | null>(null);
  const [hosts, setHosts] = useState<api.Host[]>([]);
  const [ai, setAi] = useState<api.AiOption | null>(null);
  // Permissions, checked live: macOS can turn one off after an update.
  useEffect(() => {
    const check = () => {
      api.micStatus().then(setMic).catch(() => {});
      api.accessibilityStatus().then(setTrusted).catch(() => {});
    };
    // The calendar runs a helper each time: once here, and again when you come back to the window.
    const cal = () => api.calendarState().then(setCal).catch(() => {});
    check();
    cal();
    const t = setInterval(check, 2000);
    window.addEventListener("focus", cal);
    return () => { clearInterval(t); window.removeEventListener("focus", cal); };
  }, []);
  useEffect(() => {
    api.networkHosts().then(setHosts);
    api.aiState().then((s) => setAi(api.currentAi(s))).catch(() => {});
  }, []);
  const calHost = hosts.find((h) => h.why.startsWith("Your calendar link"));
  const downloads = hosts.filter((h) => h !== calHost);
  const calText = !cal ? null : cal.status === "authorized" ? ON : cal.status === "denied" ? <span className="pstate">Off</span> : cal.status === "unavailable" ? "Not in this build" : "Not asked yet";
  return (
    <>
      <Group title="Permissions" foot={`Checked live, so if ${OS_NAME} turns one off after an update, you'll see it here.`}>
        <Row label="Microphone" sub={mic === "denied" || mic === "restricted" ? "Bingsu can't hear you, so nothing gets written down." : undefined}>
          {mic === "authorized" ? ON : mic === "denied" || mic === "restricted" ? <span className="pstate">Off</span> : mic && <span className="stat">{MIC_TEXT[mic]}</span>}
          {(mic === "denied" || mic === "restricted") && privacyUrl("Privacy_Microphone") && <button className="btn" type="button" onClick={() => settingsUrl("Privacy_Microphone")}>Open {SETTINGS_APP}</button>}
        </Row>
        {MAC && (
          <Row label="Accessibility" sub={trusted === false ? AX_OFF : undefined}>
            {trusted ? ON : trusted === false && <><span className="pstate">Off</span><button className="btn" type="button" onClick={() => settingsUrl("Privacy_Accessibility")}>Open {SETTINGS_APP}</button></>}
          </Row>
        )}
        <SystemAudioRow />
        <Row label="Calendar">
          {typeof calText === "string" ? <span className="stat">{calText}</span> : calText}
          {cal?.status === "denied" && <button className="btn" type="button" onClick={() => settingsUrl("Privacy_Calendars")}>Open {SETTINGS_APP}</button>}
          {cal?.status === "notDetermined" && (cal.source === "link"
            ? <button className="btn" type="button" onClick={() => emit("open-settings", "calendar")}>Add calendar link</button>
            : <button className="btn" type="button" onClick={() => api.calendarConnect().then(() => api.calendarState().then(setCal))}>Connect calendar</button>)}
        </Row>
        {/* Bingsu notifies through macOS's older API, which doesn't say whether they're allowed, so no state is shown. */}
        {privacyUrl("Notifications") && (
          <Row label="Notifications" sub={`Meetings and calls starting, and recordings saved. Only ${SETTINGS_APP} shows whether they're on.`}>
            <button className="btn" type="button" onClick={() => settingsUrl("Notifications")}>Open {SETTINGS_APP}</button>
          </Row>
        )}
      </Group>
      <Group>
        <Row label="What Bingsu connects to" title={[...hosts.map((h) => `${h.host}: ${h.why}`), ...(ai?.company ? [`${ai.company}: through ${ai.name}, while it's your AI`] : [])].join("\n")}
          sub={`${new Intl.ListFormat("en-GB").format([...new Set(downloads.map((h) => h.host.replace(/^\*\./, "")))])} for downloads you start${calHost ? `, ${calHost.host} for your calendar link` : ""}${ai?.company ? `, and ${ai.company} while ${ai.name} is your AI` : ""}. Nothing else: no accounts, no analytics.`} />
      </Group>
    </>
  );
}

function Storage() {
  const m = useModels();
  const [data, setData] = useState("");
  const [logs, setLogs] = useState("");
  const [counts, setCounts] = useState<{ notes: number; meetings: number; audio_bytes: number } | null>(null);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [deleted, setDeleted] = useState(false);
  useEffect(() => { appLocalDataDir().then(setData); appLogDir().then(setLogs); api.storageCounts().then(setCounts).catch(() => {}); }, []);
  const models = m.state?.installed.reduce((n, i) => n + i.bytes_on_disk, 0) ?? 0;
  const audio = counts?.audio_bytes ?? 0;
  const total = models + audio;
  return (
    <>
      <Group foot="Logs keep timings and errors, never what you say or type.">
        <Row label="Where your data lives" sub={<span className="path">{data}</span>}>
          <button className="btn" type="button" onClick={() => openPath(data)}>Show in {FILES}</button>
        </Row>
        <Row label="Space used"><span className="stat tab-num" title={`${api.mb(total)} in all`}>Recordings {api.mb(audio)}, models {api.mb(models)}</span></Row>
        <Row label="Logs and diagnostics">
          <button className="btn" type="button" onClick={() => openPath(logs)}>Open logs</button>
          <button className="btn" type="button" title="Version, models, speed checks and recent log lines" onClick={async () => { await navigator.clipboard.writeText(await api.diagnostics()); setCopied(true); setTimeout(() => setCopied(false), 1600); }}>{copied ? "Copied" : "Copy diagnostics"}</button>
        </Row>
        <Row label="Delete everything" sub={deleted ? "Everything was deleted." : "Notes, meetings and recordings. Models and settings stay."}>
          <button className="btn outline danger-text" type="button" onClick={() => api.storageCounts().then((c) => { setCounts(c); setConfirm(true); })}>Delete all…</button>
        </Row>
      </Group>
      {confirm && counts && <ConfirmSheet title="Delete everything?" action="Delete everything" onCancel={() => setConfirm(false)}
        body={`${counts.notes} notes, ${counts.meetings} meetings and ${api.mb(counts.audio_bytes)} of audio go for good, trash included. Models and settings stay.`}
        onConfirm={async () => { await api.deleteEverything(); setConfirm(false); setDeleted(true); api.storageCounts().then(setCounts); }} />}
    </>
  );
}

// ---------- About ----------

const CREDITS: [string, string][] = [
  ["Moonshine", "Moonshine AI, MIT"],
  ["Pocket TTS", "Kyutai, code MIT, weights CC-BY-4.0"],
  ["Voices Juniper and Arlo", "Kyutai voice donations, CC0"],
  ["Voice Bria", "kyutai-labs/delayed-streams-modeling"],
  ["Parakeet", "NVIDIA, CC-BY-4.0"],
  ["sherpa-onnx", "Next-gen Kaldi, Apache-2.0, with ONNX Runtime (MIT)"],
  ["espeak-ng, which makes Bingsu GPL-3.0", "GPL-3.0"],
  ["Icons and type", "Lucide (ISC), Fredoka (OFL 1.1)"],
];

function About() {
  const [version, setVersion] = useState("");
  useEffect(() => { getVersion().then(setVersion).catch(() => {}); }, []);
  return (
    <>
      <div className="about">
        <img className="mark" src={appIcon} alt="" />
        <div><h3>bingsu</h3><span className="stat">Version {version}, GPL-3.0</span></div>
      </div>
      <Group title="Thanks to" foot="Other models list their licence under Models. With thanks to Yogurt and Handy, whose ideas shaped this app. Never clone a voice without consent.">
        {CREDITS.map(([n, t]) => <Row key={n} label={n}><span className="stat">{t}</span></Row>)}
      </Group>
    </>
  );
}
