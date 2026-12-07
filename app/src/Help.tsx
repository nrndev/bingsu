// Help (D37): the ? at the foot of the sidebar. Short guides, live troubleshooting, shortcuts, what
// stays on this Mac, what's new, and Report a Bug. Like Settings, Help takes over the sidebar.
import { useEffect, useState, type ReactNode } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";
import * as api from "./api";
import { Bug, ChevronLeft, Copy, ExternalLink, Folder, Gift, Keyboard, Lock, LifeBuoy, MessageCircle, NotebookPen, Mic, Search as SearchIcon, Users } from "./icons";
import { Mascot } from "./Mascot";
import { SHORTCUTS } from "./Palette";
import { HERE, MAC, SETTINGS_APP, WINDOWS, YOURS, keys as osKeys, privacyUrl, type Privacy } from "./platform";

/** Bingsu's GitHub "new issue" page. Without it, Report a Bug only copies the report.
 *  It's also allowed in capabilities/default.json (opener:allow-open-url), and nowhere else is. */
export const BUG_URL: string | null = "https://github.com/nrndev/bingsu/issues/new";

export type HelpId = "dictate" | "notes" | "meetings" | "folders" | "ask" | "troubleshooting" | "shortcuts" | "privacy" | "whatsnew";
type Section = { id: HelpId; label: string; Icon: typeof Mic; words: string };
export const HELP: Section[] = [
  { id: "dictate", label: "Dictate anywhere", Icon: Mic, words: "hotkey hold talk speak paste type any app accessibility history" },
  { id: "notes", label: "Notes", Icon: NotebookPen, words: "start recording note read aloud voice new note copy save wav" },
  { id: "meetings", label: "Meetings", Icon: Users, words: "record call both sides pause finish transcript summary calendar" },
  { id: "folders", label: "Folders", Icon: Folder, words: "workspace add to folder drag icon emoji rename delete" },
  { id: "ask", label: "Ask", Icon: MessageCircle, words: "question answer ai citations claude codex ollama" },
  { id: "troubleshooting", label: "Troubleshooting", Icon: LifeBuoy, words: "problem not working microphone hear paste accessibility calendar model ai fix" },
  { id: "shortcuts", label: "Keyboard shortcuts", Icon: Keyboard, words: "keys shortcut command" },
  { id: "privacy", label: "Privacy", Icon: Lock, words: "what stays on this mac private offline online data cloud" },
  { id: "whatsnew", label: "What's new", Icon: Gift, words: "new version update changes" },
];
export const isHelp = (s: string): s is HelpId => HELP.some((h) => h.id === s);
const GUIDES = HELP.slice(0, 5), REFERENCE = HELP.slice(5);
const matches = (s: Section, q: string) => !q.trim() || `${s.label} ${s.words}`.toLowerCase().includes(q.trim().toLowerCase());

export function HelpNav({ id, back, query, onQuery, onPick, onClose, onReport }: { id: HelpId; back: string; query: string; onQuery: (q: string) => void; onPick: (id: HelpId) => void; onClose: () => void; onReport: () => void }) {
  const row = (s: Section) => <button key={s.id} className="nav" type="button" aria-current={id === s.id ? "page" : undefined} onClick={() => onPick(s.id)}><s.Icon className="i" aria-hidden />{s.label}</button>;
  const guides = GUIDES.filter((s) => matches(s, query)), reference = REFERENCE.filter((s) => matches(s, query));
  useEffect(() => { const all = [...guides, ...reference]; if (query.trim() && all.length && !all.some((s) => s.id === id)) onPick(all[0].id); }, [query]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="side-body set-nav help-nav">
      <button className="set-back" type="button" onClick={onClose} title={`Back to ${back} (Esc)`}><ChevronLeft className="i" aria-hidden /><span>{back}</span></button>
      <label className="field set-search"><SearchIcon className="i" aria-hidden /><input value={query} placeholder="Search help" aria-label="Search help" onChange={(e) => onQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); onQuery(""); } }} /></label>
      {guides.length > 0 && <p className="hsec">Getting started</p>}
      {guides.map(row)}
      {reference.length > 0 && <p className="hsec">When something's off</p>}
      {reference.map(row)}
      {!guides.length && !reference.length && <p className="set-none">No help matches.</p>}
      <div className="spacer" />
      <button className="nav" type="button" onClick={onReport}><Bug className="i" aria-hidden />Report a bug…</button>
    </div>
  );
}

function Steps({ children }: { children: ReactNode }) { return <ol className="help-steps">{children}</ol>; }
const Keys = ({ keys }: { keys: string[] }) => <>{keys.map((k) => <kbd key={k}>{k}</kbd>)}</>;

/** What changed in this version: on the Help page, and once after an update (WhatsNew). */
const NEW: [string, string][] = [
  ["Bingsu 0.1.2", "Bingsu opens on Linux desktops that use Wayland, such as Hyprland on Omarchy. 0.1.1 closed as soon as it started there. On Mac and Windows, nothing changes."],
  ["One command for Linux", "The install command in the README picks the right package for your distro and chip. Run it again to update."],
  ["Fedora, openSUSE and Arch", "An .rpm and an Arch package join the AppImage and the .deb."],
  ["ARM64 Linux", "Bingsu runs on ARM64 Linux computers too, with the notes engine built for them."],
  ["Updates", "Bingsu has no updater yet. New versions are announced on GitHub."],
];

export function HelpPage({ id, loaded, onClose, onSettings, onReport, onTour }: {
  id: HelpId; loaded: api.Loaded | null; onClose: () => void; onSettings: (tab: api.SettingsTab) => void; onReport: () => void; onTour: () => void;
}) {
  const [keys, setKeys] = useState<string[]>([]);
  useEffect(() => { api.hotkey().then((h) => setKeys(api.keycaps(h))).catch(() => {}); }, []);
  // A Settings path in the guides opens that section, rather than asking you to find it.
  const Go = ({ tab, children }: { tab: api.SettingsTab; children: ReactNode }) => <button className="link" type="button" onClick={() => onSettings(tab)}>{children}</button>;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".scrim")) return;
      e.preventDefault();
      onClose();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, [onClose]);
  const section = HELP.find((s) => s.id === id)!;
  const body: Record<HelpId, ReactNode> = {
    dictate: (
      <>
        <Steps>
          <li>In any app, put the cursor where the words should go.</li>
          <li>Hold <Keys keys={keys} /> and talk.</li>
          <li>Let go. Your words appear where you were typing, written on {HERE}.</li>
        </Steps>
        <p>{MAC && "The first time, macOS asks to let Bingsu use the microphone, and Accessibility so it can paste into other apps. "}Every dictation is kept in History for as long as you choose in <Go tab="dictation">Settings → Dictation</Go>.</p>
        <p><button className="link" type="button" onClick={onTour}>Show the welcome tour again</button></p>
      </>
    ),
    notes: (
      <>
        <p>Notes are things you say or type to keep. On Notes, press <b>Record note</b> ({osKeys("⌘R")}), talk, and press Stop. Or press {osKeys("⌘N")} to type one.</p>
        <p><b>Read aloud</b> reads a note in the voice you pick from ⋯ → Voice. The download button saves it as a sound file.</p>
      </>
    ),
    meetings: (
      <>
        <p>On Meetings, press <b>Record meeting</b> when a call starts. Bingsu records your microphone and {MAC ? "your Mac's" : "your computer's"} sound, and writes both down as the call goes. Let everyone know you're recording.</p>
        <p>The title bar shows the time, Pause and Finish. After Finish, the meeting has its transcript, your notes and, with an AI chosen in <Go tab="ai">Settings → AI</Go>, a summary.</p>
        <p>With your calendar connected, recordings take the event's name, and Bingsu reminds you when a meeting starts. It never joins a call.</p>
      </>
    ),
    folders: (
      <>
        <p>Folders live in <b>Your workspace</b> in the sidebar. Press + to make one. A meeting can be in several.</p>
        <p>To file a meeting, use <b>Add to folder</b> beside its date, ⋯ → Add to Folder, or drag it onto a folder. Right-click a folder to rename it, give it an icon or an emoji, move it or delete it. Deleting a folder keeps its meetings.</p>
      </>
    ),
    ask: (
      <>
        <p>Ask ({osKeys("⌘J")}) answers questions about your meetings, with numbered links to the moments it used. It needs an AI: Bingsu's own, or Claude Code, Codex, Ollama or LM Studio, in <Go tab="ai">Settings → AI</Go>.</p>
      </>
    ),
    troubleshooting: <Troubleshooting loaded={loaded} onSettings={onSettings} />,
    shortcuts: (
      <div className="help-keys">
        {SHORTCUTS.map(([group, rows]) => (
          <section key={group} className="grp"><h3>{group}</h3>
            <div className="grp-box keys-list">{rows.map(([what, k]) => <div key={what} className="srow"><div><b>{what}</b></div><div className="ctl"><kbd>{k}</kbd></div></div>)}</div>
          </section>
        ))}
      </div>
    ),
    privacy: (
      <ul className="help-facts">
        <li><b>Your voice never leaves {HERE}.</b> Speech is written down and read aloud on {HERE}, with models stored here.</li>
        <li><b>Notes, meetings, recordings and folders stay here,</b> in Bingsu's folder in {MAC ? "your Library" : WINDOWS ? "your AppData folder" : "your home folder's .local/share"}. Delete everything from <Go tab="storage">Settings → Storage</Go>.</li>
        <li><b>Online AIs only get what you send.</b> With Claude Code or Codex chosen, Ask sends your question and the matching excerpts to that company, and a summary sends the whole meeting, only when you press Summarize.</li>
        <li><b>Logs hold no words.</b> Only timings, model names and errors. A bug report shows you everything before it leaves {YOURS}.</li>
        <li><b>Bingsu downloads only models,</b> over HTTPS from the sources listed in <Go tab="models">Settings → Models</Go>, checked against known fingerprints.</li>
      </ul>
    ),
    whatsnew: <NewList />,
  };
  return (
    <div className="content set-page help-page">
      <div className="set-head"><h2 className="title">{section.label}</h2></div>
      {body[id]}
      {id !== "troubleshooting" && <p className="help-foot">Still stuck? <button className="link" type="button" onClick={onReport}>Report a bug</button>.</p>}
    </div>
  );
}

function NewList() {
  const [v, setV] = useState("");
  useEffect(() => { getVersion().then(setV).catch(() => {}); }, []);
  return (
    <>
      <p className="hsub">Bingsu {v}</p>
      <ul className="help-facts">{NEW.map(([t, d]) => <li key={t}><b>{t}.</b> {d}</li>)}</ul>
    </>
  );
}

/** Shown once after an update. */
export function WhatsNew({ onClose }: { onClose: () => void }) {
  const [v, setV] = useState("");
  useEffect(() => { getVersion().then(setV).catch(() => {}); }, []);
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="dialog narrow" role="dialog" aria-label="What's new in Bingsu" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
        <div className="sheet-head"><Mascot mood="happy" /><div><h3>What's new in Bingsu</h3>{v && <p>Version {v}</p>}</div></div>
        <ul className="help-facts">{NEW.map(([t, d]) => <li key={t}><b>{t}.</b> {d}</li>)}</ul>
        <div className="acts"><button className="btn primary" type="button" autoFocus onClick={onClose}>Continue</button></div>
      </div>
    </div>
  );
}

/** The button that opens a permission's page, where this computer has one. */
const fixIn = (p: Privacy) => { const u = privacyUrl(p); return u ? <button className="btn" type="button" onClick={() => openUrl(u).catch(() => {})}><ExternalLink className="i" aria-hidden />Open {SETTINGS_APP}</button> : undefined; };

/** Live checks of what Bingsu needs; anything amber has the button that fixes it. They refresh
 *  when you come back to the window. */
function Troubleshooting({ loaded, onSettings }: { loaded: api.Loaded | null; onSettings: (tab: api.SettingsTab) => void }) {
  const [perm, setPerm] = useState<api.Permissions | null>(null);
  const [ai, setAi] = useState<api.AiState | null>(null);
  useEffect(() => {
    const load = () => { api.permissions().then(setPerm).catch(() => {}); api.aiState().then(setAi).catch(() => {}); };
    load();
    addEventListener("focus", load);
    return () => removeEventListener("focus", load);
  }, []);
  const cur = api.currentAi(ai);
  const Fix = ({ title, ok, state, text, action }: { title: string; ok: boolean; state: string; text: string; action?: ReactNode }) => (
    <div className="fixrow" role="group" aria-label={title}>
      <div className="fx-top"><b>{title}</b><span className={`fx-state pstate ${ok ? "ok" : "bad"}`}>{state}</span></div>
      <p>{text}</p>
      {!ok && action}
    </div>
  );
  if (!perm) return <div className="grp-box fixes" />;
  return (
    <>
      <p className="hsub">Live checks of what Bingsu needs. Anything amber has a button that fixes it.</p>
      <div className="grp-box fixes">
        <Fix title="Bingsu can't hear me" ok={perm.microphone === "allowed"}
          state={perm.microphone === "allowed" ? "Microphone on" : perm.microphone === "denied" ? "Microphone off" : "Microphone not asked yet"}
          text={perm.microphone === "not-asked" ? "macOS asks the first time you record." : "Talk and watch the meter in Settings → Dictation."}
          action={perm.microphone === "denied" ? fixIn("Privacy_Microphone") : undefined} />
        {MAC && <Fix title="My words don't appear where I'm typing" ok={perm.accessibility} state={perm.accessibility ? "Accessibility on" : "Accessibility off"}
          text="Bingsu needs Accessibility to paste into other apps. Turn it on, then come back." action={fixIn("Privacy_Accessibility")} />}
        <Fix title="Meetings don't get their names" ok={perm.calendar === "allowed"} state={perm.calendar === "allowed" ? "Calendar on" : perm.calendar === "denied" ? "Calendar off" : "Calendar not connected"}
          text="Bingsu names a recording after the calendar event it overlaps."
          action={perm.calendar === "denied" ? fixIn("Privacy_Calendars") : <button className="btn" type="button" onClick={() => onSettings("calendar")}>Connect calendar</button>} />
        <Fix title="Nothing gets written down" ok={!!loaded?.stt_model} state={loaded?.stt_model ? `${loaded.stt_model} is ready` : "No speech model"}
          text={loaded?.stt_model ? "If words come out wrong, try a bigger model in Settings → Models." : "Download a speech model in Settings → Models."}
          action={<button className="btn" type="button" onClick={() => onSettings("models")}>Open Models</button>} />
        <Fix title="Summaries and Ask don't answer" ok={!!cur?.found} state={cur?.found ? `${cur.name} found` : cur ? `${cur.name} not found` : "No AI chosen"}
          text={cur?.found ? "Pick another AI in Settings → AI if this one stops working." : `Choose an AI that's on ${HERE} in Settings → AI.`}
          action={<button className="btn" type="button" onClick={() => onSettings("ai")}>Choose an AI</button>} />
      </div>
    </>
  );
}

/** Report a Bug: say what happened, see exactly what's included, then copy it or open GitHub. */
export function BugSheet({ onClose }: { onClose: () => void }) {
  const [what, setWhat] = useState("");
  const [log, setLog] = useState(true);
  const [diag, setDiag] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => { api.bugReport(log).then(setDiag).catch((e) => setDiag(api.message(e))); }, [log]);
  const report = `## What happened\n\n${what.trim() || "(not described)"}\n\n## Details\n\n\`\`\`\n${diag}\n\`\`\`\n`;
  const copy = () => navigator.clipboard.writeText(report).then(() => setCopied(true)).catch(() => {});
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="dialog bug" role="dialog" aria-label="Report a bug" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
        <div className="sheet-head"><Mascot mood="idle" /><div><h3>Report a bug</h3><p>Say what happened. You'll see everything before it leaves {YOURS}.</p></div></div>
        <label className="lbl2" htmlFor="bug-what">What happened?</label>
        <textarea id="bug-what" className="ta" value={what} autoFocus placeholder="What you did, what you expected, and what happened instead." onChange={(e) => { setWhat(e.target.value); setCopied(false); }} />
        <p className="lbl2">What's included</p>
        <pre className="diag" aria-label="What's included">{diag}</pre>
        <label className="cb"><input type="checkbox" checked={log} onChange={(e) => { setLog(e.target.checked); setCopied(false); }} />Include the recent log</label>
        <div className="acts">
          <span className="hint">{BUG_URL ? "Open on GitHub fills in the version; the rest is copied for you to paste." : copied ? "Copied. Paste it wherever you report bugs." : "Copies the report for you to paste."}</span>
          <button className="btn outline" type="button" onClick={onClose}>Cancel</button>
          <button className={`btn${BUG_URL ? "" : " primary"}`} type="button" onClick={copy}><Copy className="i" aria-hidden />{copied ? "Copied" : "Copy report"}</button>
          {BUG_URL && (
            <button className="btn primary" type="button" onClick={async () => {
              await copy();
              // Only the title and the version line go in the link; the full report is on the clipboard.
              const q = new URLSearchParams({ title: what.trim().split("\n")[0].slice(0, 80) || "Bug report", body: `${diag.split("\n")[0]}\n\nPaste the report from your clipboard here.` });
              openUrl(`${BUG_URL}?${q}`).catch(() => {});
            }}><ExternalLink className="i" aria-hidden />Open on GitHub</button>
          )}
        </div>
      </div>
    </div>
  );
}
