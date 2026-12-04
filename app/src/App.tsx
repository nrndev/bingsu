// The shell (PRD 8.5): title bar, sidebar, the page and the status footer, or the first run (P2.4).
import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ChevronLeft, ChevronRight, CircleQuestionMark, Clock, Cloud, Download, Ellipsis, House, Lock, MessageCircle, Mic, Moon, NotebookPen, PanelLeft, Settings as Gear, Sun, Trash2, Users } from "./icons";
import { AskPage } from "./Ask";
import { HomePage } from "./Home";
import { HistoryPage } from "./History";
import { Library, MeetingView, TrashPage } from "./Meetings";
import * as api from "./api";
import { FirstRun, VoiceCheckScreen } from "./FirstRun";
import { Mascot, setFaceOn, useActivity } from "./Mascot";
import { Palette, ShortcutSheet, type Command } from "./Palette";
import { Notes } from "./Notes";
import { ACTIVE, getSetting, setSetting, useModels, useSetting } from "./prefs";
import { isTab, SettingsNav, SettingsPage } from "./Settings";
import { EMPTY, step, visit, forget, forgetFolder, type Place, type Trail } from "./nav";
import { FolderPage, useFolderDelete, useFolders, Workspace } from "./Folders";
import { BugSheet, HelpNav, HelpPage, isHelp, WhatsNew, type HelpId } from "./Help";
import { getVersion } from "@tauri-apps/api/app";
import { PageMenu, RecordSlot, popup, type MenuItem } from "./titlebar";
import { HERE, MAC, keys as osKeys } from "./platform";


type Page = "home" | "notes" | "meetings" | "meeting" | "folder" | "history" | "ask" | "trash";
type Models = { state: "loading" } | { state: "ready"; loaded: api.Loaded } | { state: "error"; error: string };
type Mode = "checking" | "setup" | "recheck" | "app" | "tour";

/** Whether the Mac is in dark mode right now. */
const MAC_DARK = window.matchMedia("(prefers-color-scheme: dark)");
function useMacDark() {
  const [dark, setDark] = useState(MAC_DARK.matches);
  useEffect(() => { const f = () => setDark(MAC_DARK.matches); MAC_DARK.addEventListener("change", f); return () => MAC_DARK.removeEventListener("change", f); }, []);
  return dark;
}

export default function App() {
  const [page, setPage] = useState<Page>("home"); // Home first (D35)
  const [online, setOnline] = useState<string | null>(null);
  useEffect(() => { api.aiState().then((s) => { const c = api.currentAi(s); setOnline(c?.company ? c.name : null); }).catch(() => {}); }, [page]);
  const [meetingId, setMeetingId] = useState<number | null>(null);
  // The title bar names the page, as Finder does (title bar A, D39).
  const [meetingTitle, setMeetingTitle] = useState("");
  useEffect(() => { if (meetingId !== null && page === "meeting") api.meeting(meetingId).then((d) => setMeetingTitle(d.meeting.title)).catch(() => {}); }, [meetingId, page]);
  const [focusMs, setFocusMs] = useState<number | null>(null);
  // Going to a page leaves Settings, Help and ⌘K, from a key, a command or a link alike.
  const go = (p: Page) => { setSettings(null); setHelp(null); setOverlay(null); setPage(p); };
  const openMeeting = (id: number, ms: number | null = null) => { setMeetingId(id); setFocusMs(ms); go("meeting"); };
  // Folders (D36): the sidebar's workspace and a folder's page.
  const folders = useFolders();
  const [folderId, setFolderId] = useState<number | null>(null);
  const openFolder = (id: number) => { setFolderId(id); go("folder"); };
  const goneFolder = useRef<number | null>(null);
  const deletion = useFolderDelete((id) => {
    goneFolder.current = id;
    setTrail((t) => forgetFolder(t, id));
    setPage((p) => (p === "folder" && folderIdRef.current === id ? "meetings" : p));
  });
  const folderIdRef = useRef(folderId);
  folderIdRef.current = folderId;
  const [mode, setMode] = useState<Mode>("checking");
  const [collapsed, setCollapsed] = useState(() => window.innerWidth < 760);
  const [models, setModels] = useState<Models>({ state: "loading" });
  const [input, setInput] = useState<string | null>(null);
  const [overlay, setOverlay] = useState<"palette" | "shortcuts" | null>(null);
  const [installed, setInstalled] = useState<{ id: string; name: string; role: string }[]>([]);
  const [sleepy, setSleepy] = useState(false);
  const act = useActivity();
  // Settings live in this window (D33): the sidebar lists the sections, the page shows one.
  const [settings, setSettings] = useState<api.SettingsTab | null>(null);
  const [settingsQuery, setSettingsQuery] = useState("");
  const [settingsSub, setSettingsSub] = useState<{ key: string; title: string } | null>(null);
  const openSettings = useCallback(async (tab?: api.SettingsTab | null) => {
    setHelp(null);
    const t = tab ?? (await getSetting<string>("settings_tab", "general"));
    setSettings(isTab(t) ? t : "general");
    setSettingsSub(null);
    setSettingsQuery("");
  }, []);
  const pickSection = useCallback((t: api.SettingsTab) => { setSettings(t); setSettingsSub(null); setSetting("settings_tab", t); }, []);
  // Help (D37) takes over the sidebar the way Settings does.
  const [help, setHelp] = useState<HelpId | null>(null);
  const [helpQuery, setHelpQuery] = useState("");
  const [bug, setBug] = useState(false);
  const openHelp = useCallback((id: HelpId) => { setSettings(null); setHelp(id); setHelpQuery(""); }, []);
  const closeSettings = useCallback(() => setSettings(null), []);
  const [starting, setStarting] = useState<api.CalEvent | null>(null);
  // A meeting moved to the Trash says so for 5 seconds, with Undo, as notes and folders do.
  const [gone, setGone] = useState<{ id: number; title: string } | null>(null);
  useEffect(() => { if (!gone) return; const t = setTimeout(() => setGone(null), 5000); return () => clearTimeout(t); }, [gone]);
  const [call, setCall] = useState<api.CallPrompt | null>(null);
  // What's New shows once after an update; someone who just set Bingsu up has nothing to catch up on.
  const [whatsNew, setWhatsNew] = useState(false);
  const setUpNow = useRef(false);
  useEffect(() => {
    if (mode === "setup") setUpNow.current = true;
    if (mode !== "app") return;
    Promise.all([getVersion(), getSetting<string | null>("seen_version", null)]).then(([v, seen]) => {
      if (seen === v) return;
      if (setUpNow.current) setSetting("seen_version", v); else setWhatsNew(true);
    }).catch(() => {});
  }, [mode]);

  // Back and Forward (D34): every change of place is a step, unless it was Back or Forward itself.
  const place: Place = help ? { help } : settings ? { settings, sub: settingsSub } : { page, meeting: page === "meeting" ? meetingId : null, folder: page === "folder" ? folderId : null };
  const placeKey = JSON.stringify(place);
  const [trail, setTrail] = useState<Trail>(EMPTY);
  const here = useRef<Place | null>(null);
  const jumping = useRef(false);
  const trashed = useRef<number | null>(null);
  useEffect(() => {
    const from = here.current, jumped = jumping.current, gone = trashed.current, goneF = goneFolder.current;
    here.current = place; jumping.current = false; trashed.current = null; goneFolder.current = null;
    setTrail((t) => {
      let n = from && !jumped ? visit(t, from, place) : t;
      if (gone != null) n = forget(n, gone);
      return goneF == null ? n : forgetFolder(n, goneF);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey]);
  const jump = (dir: "back" | "forward") => {
    const s = step(trail, place, dir);
    if (!s) return;
    jumping.current = true;
    setTrail(s.trail);
    const to = s.to;
    if ("help" in to) { setSettings(null); setHelp(isHelp(to.help) ? to.help : "dictate"); return; }
    setHelp(null);
    if ("settings" in to) { setSettings(to.settings as api.SettingsTab); setSettingsSub(to.sub); return; }
    setSettings(null);
    if (to.meeting != null) { setMeetingId(to.meeting); setFocusMs(null); }
    if (to.folder != null) setFolderId(to.folder);
    setPage(to.page as Page);
  };
  const jumpRef = useRef(jump);
  jumpRef.current = jump;

  // A meeting recording anywhere shows in the title bar; a note being recorded keeps Record on Stop.
  const [live, setLive] = useState<api.ActiveMeeting | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  const liveRef = useRef(live);
  liveRef.current = live;
  useEffect(() => {
    const poll = () => api.activeMeeting().then(setLive).catch(() => {});
    poll();
    const t = setInterval(poll, live ? 1000 : 3000);
    return () => clearInterval(t);
  }, [!!live]); // eslint-disable-line react-hooks/exhaustive-deps
  const pageMenu = useRef<(() => MenuItem[]) | null>(null);
  // The sun and moon flip Light and Dark (D35); Settings → General can still follow the Mac.
  const [theme, setTheme] = useSetting<string>("theme", "system");
  const macDark = useMacDark();
  const dark = theme === "dark" || (theme !== "light" && macDark);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  // Sheets are modal, as on a Mac: Tab and Shift-Tab stay inside the one on top (P5.4).
  useEffect(() => {
    const onTab = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const scrims = document.querySelectorAll<HTMLElement>(".scrim");
      const top = scrims[scrims.length - 1];
      if (!top) return;
      const items = [...top.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])')]
        .filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
      if (!items.length) return;
      const first = items[0], last = items[items.length - 1], at = document.activeElement as HTMLElement | null;
      const inside = !!at && top.contains(at);
      if (e.shiftKey && (at === first || !inside)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (at === last || !inside)) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onTab, true);
    return () => document.removeEventListener("keydown", onTab, true);
  }, []);
  // FR-2: models load in the background; the UI responds meanwhile. No model yet: the first run.
  const loadAll = useCallback(async () => {
    setModels({ state: "loading" });
    try {
      const loaded = await api.loadModels();
      const done = await getSetting("setup_done", false);
      setModels({ state: "ready", loaded });
      setMode(loaded.needs_setup || !done ? "setup" : "app");
    } catch (e) {
      setModels({ state: "error", error: api.message(e) });
      setMode("app");
    }
  }, []);
  const refreshMic = useCallback(() => { api.devices().then((d) => setInput(d.input)); }, []);
  useEffect(() => {
    // The overlay title bar and its traffic lights exist on macOS only.
    document.documentElement.dataset.os = MAC ? "mac" : "other";
    loadAll();
  }, [loadAll]);

  // The bingsu face switch (P5.12), and the sleepy face after 10 idle minutes.
  const [face] = useSetting("mascot", true);
  useEffect(() => setFaceOn(face), [face]);
  // The mic you pick in Settings shows in the footer.
  const [micSetting] = useSetting<string | null>("input_device", null);
  useEffect(() => { refreshMic(); }, [micSetting, refreshMic]);
  useEffect(() => {
    let t = window.setTimeout(() => setSleepy(true), 600_000);
    const wake = () => { setSleepy(false); clearTimeout(t); t = window.setTimeout(() => setSleepy(true), 600_000); };
    window.addEventListener("keydown", wake);
    window.addEventListener("pointermove", wake);
    return () => { clearTimeout(t); window.removeEventListener("keydown", wake); window.removeEventListener("pointermove", wake); };
  }, []);
  // Installed models, so the palette can switch to them.
  useEffect(() => {
    if (overlay !== "palette") return;
    api.modelsState().then((m) => setInstalled([
      ...m.installed.map((i) => { const e = m.catalog.models.find((x) => x.id === i.id)!; return { id: i.id, name: e.name, role: e.role }; }),
      ...m.own.map((o) => ({ id: o.id, name: o.id, role: "speech" })),
    ]));
  }, [overlay]);

  useEffect(() => {
    const onResize = () => { if (window.innerWidth < 760) setCollapsed(true); };
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (document.querySelector(".scrim > .dialog")) return; // a sheet is modal: nothing changes behind it
      if (mod && e.key === ",") { e.preventDefault(); openSettings(); }
      else if (mod && e.key === "?") { e.preventDefault(); openHelp("dictate"); }
      else if (mod && e.key.toLowerCase() === "k") { e.preventDefault(); setOverlay((o) => (o === "palette" ? null : "palette")); }
      else if (mod && e.key === "/") { e.preventDefault(); setOverlay((o) => (o === "shortcuts" ? null : "shortcuts")); }
      else if (mod && e.key === "1") { e.preventDefault(); go("home"); }
      else if (mod && e.key === "2") { e.preventDefault(); go("notes"); }
      else if (mod && e.key === "3") { e.preventDefault(); go("meetings"); }
      else if (mod && e.key === "4") { e.preventDefault(); go("history"); }
      else if (mod && e.key.toLowerCase() === "j") { e.preventDefault(); go("ask"); }
      else if (mod && e.key === "[") { e.preventDefault(); jumpRef.current("back"); }
      else if (mod && e.key === "]") { e.preventDefault(); jumpRef.current("forward"); }
      else if (mod && e.shiftKey && e.key.toLowerCase() === "n") { e.preventDefault(); api.startMeeting().then((id) => openMeeting(id)).catch(() => go("meetings")); }
    };
    // A mouse's side buttons step back and forward too.
    const onMouse = (e: MouseEvent) => { if (e.button === 3) jumpRef.current("back"); if (e.button === 4) jumpRef.current("forward"); };
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onKey);
    window.addEventListener("mouseup", onMouse);
    // A model switched in Settings, and Check again for your voice.
    const un1 = listen<api.Loaded>("models-loaded", (e) => setModels({ state: "ready", loaded: e.payload }));
    // The menu bar's Settings… and a dictation that needs Accessibility open Settings here.
    const un5 = listen<api.SettingsTab | null>("open-settings", (e) => openSettings(e.payload));
    const un6 = listen<string>("settings-tab", (e) => setSettings((cur) => (cur && isTab(e.payload) ? e.payload : cur)));
    const un2 = listen("voice-recheck", () => { getCurrentWindow().show(); getCurrentWindow().setFocus(); if (!liveRef.current) setMode("recheck"); });
    // Phase 8: a meeting is starting (never records by itself), and the tray's Record item.
    const un3 = listen<api.CalEvent>("event-starting", (e) => setStarting(e.payload));
    // Call detection: a call app took the microphone. Bingsu asks; it never records by itself.
    const unCall = listen<api.CallPrompt>("call-started", (e) => { setStarting(null); setCall(e.payload); });
    // The menu bar sends the very event its item names.
    const un4 = listen<api.CalEvent | null>("record-next-event", (e) => {
      if (e.payload) api.startMeeting(undefined, e.payload).then((id) => openMeeting(id)).catch(() => go("meetings"));
    });
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mouseup", onMouse);
      [un1, un2, un3, un4, un5, un6, unCall].forEach((u) => u.then((f) => f()));
    };
  }, []);

  if (mode === "checking") return <div className="onb" data-tauri-drag-region />;
  if (mode === "setup") return <FirstRun onDone={loadAll} />;
  // Help's tour: the opening and Try it, without the setup screens.
  if (mode === "tour") return <FirstRun tour onDone={() => setMode("app")} />;
  if (mode === "recheck") return <VoiceCheckScreen onDone={() => setMode("app")} />;

  const loaded = models.state === "ready" ? models.loaded : null;
  const shown: Page | null = settings || help ? null : page;
  const inSide = !!(settings || help); // a section list owns the sidebar
  // Help opened from Settings goes back to Settings, and the other way round.
  const prev = step(trail, place, "back")?.to;
  const fromSettings = !!help && !!prev && "settings" in prev, fromHelp = !!settings && !!prev && "help" in prev;
  const leaveSettings = fromHelp ? () => jump("back") : closeSettings;
  const helpMenu = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    popup([
      { text: "Dictate Anywhere", run: () => openHelp("dictate") },
      { text: "Troubleshooting", run: () => openHelp("troubleshooting") },
      { text: "Keyboard Shortcuts", run: () => setOverlay("shortcuts") },
      { text: "Privacy", run: () => openHelp("privacy") },
      { text: "What's New", run: () => openHelp("whatsnew") },
      "-",
      { text: "Show the Welcome Tour Again", run: () => setMode("tour") },
      "-",
      { text: "Report a Bug…", run: () => setBug(true) },
    ], { x: r.left, y: r.top - 8 });
  };
  const ready = !!loaded?.stt_model;
  // Record does what the page is about (D34): a meeting on Meetings, a note anywhere else.
  const liveHere = !!live && shown === "meeting" && meetingId === live.id;
  const recFor = noteBusy ? "notes" : live ? (liveHere ? "meeting" : "elsewhere") : shown === "meetings" || shown === "meeting" || shown === "folder" ? "meetings" : "notes";
  const folder = folders.find((f) => f.id === folderId) ?? null;
  // ⌘K finds what you said too (D39): meetings open, notes go to Notes, dictations to History.
  const findSaid = async (q: string) => (await api.search(q)).slice(0, 12).map((h): Command => {
    const text = h.snippet.replace(/\[([^\]]*)\]/g, "$1");
    return h.kind === "meeting" ? { group: "Meeting", title: `${h.title} · ${text}`, run: () => openMeeting(Number(h.id)) }
      : h.kind === "dictation" ? { group: "Dictation", title: text, run: () => go("history") }
      : { group: "Note", title: text, run: () => go("notes") };
  });
  const pageName = ({ home: "Home", notes: "Notes", meetings: "Meetings", meeting: meetingTitle || "Meeting", folder: folder?.name ?? "Folder", history: "History", ask: "Ask", trash: "Trash" } as Record<Page, string>)[page];
  // The title bar names the area (Settings, Help) or the page; the sidebar's back link names where it goes.
  const barTitle = settings ? "Settings" : help ? "Help" : pageName;
  const more = (e: { currentTarget: HTMLElement }) => {
    const r = e.currentTarget.getBoundingClientRect();
    const own = pageMenu.current?.() ?? [];
    const common: MenuItem[] = [{ text: "Keyboard Shortcuts", run: () => setOverlay("shortcuts") }];
    if (!settings) common.push({ text: "Settings…", run: () => openSettings() });
    popup(own.length ? [...own, "-", ...common] : common, { x: r.left, y: r.bottom + 6 });
  };
  const commands: Command[] = [
    { group: "Action", title: "Record note", keys: "⌘R", run: () => { go("notes"); window.dispatchEvent(new Event("bingsu:record")); } },
    { group: "Action", title: "New note", keys: "⌘N", run: () => { go("notes"); window.dispatchEvent(new Event("bingsu:new-note")); } },
    ...(live ? [] : [{ group: "Action", title: "Check my voice again", run: () => setMode("recheck") }]),
    { group: "Action", title: "Show keyboard shortcuts", keys: "⌘/", run: () => setOverlay("shortcuts") },
    { group: "Page", title: "Home", keys: "⌘1", run: () => go("home") },
    { group: "Page", title: "Notes", keys: "⌘2", run: () => go("notes") },
    { group: "Page", title: "Meetings", keys: "⌘3", run: () => go("meetings") },
    { group: "Page", title: "History", keys: "⌘4", run: () => go("history") },
    ...folders.map((f) => ({ group: "Folder", title: f.name, run: () => openFolder(f.id) })),
    { group: "Page", title: "Trash", run: () => go("trash") },
    { group: "Page", title: "Ask about your meetings", keys: "⌘J", run: () => go("ask") },
    { group: "Action", title: "Record meeting", keys: "⇧⌘N", run: () => { api.startMeeting().then((id) => openMeeting(id)).catch(() => go("meetings")); } },
    { group: "Page", title: "Settings", keys: "⌘,", run: () => openSettings("general") },
    { group: "Setting", title: "Dictation: shortcut, how text arrives, your words", run: () => openSettings("dictation") },
    { group: "Setting", title: "Models: download and switch", run: () => openSettings("models") },
    { group: "Setting", title: "Choose your AI: Bingsu's own, Claude Code, Codex, Ollama, LM Studio", run: () => openSettings("ai") },
    { group: "Setting", title: "AI apps: let Claude, Codex or Cursor read Bingsu", run: () => openSettings("apps") },
    { group: "Setting", title: "Meetings: keeping audio, system audio", run: () => openSettings("meetings") },
    { group: "Setting", title: "Calendar: connect, choose calendars, reminders", run: () => openSettings("calendar") },
    { group: "Setting", title: "Privacy: permissions and what Bingsu connects to", run: () => openSettings("privacy") },
    { group: "Setting", title: "Storage: where your data lives, logs, delete everything", run: () => openSettings("storage") },
    { group: "Setting", title: "Appearance, languages, the Bingsu face", run: () => openSettings("general") },
    { group: "Setting", title: "Microphone, your voice, History", run: () => openSettings("dictation") },
    { group: "Setting", title: "About and credits", run: () => openSettings("about") },
    ...installed
      .filter((m) => m.id !== loaded?.stt_id && m.id !== loaded?.tts_id)
      .map((m) => ({
        group: "Model",
        title: `${m.role === "voice" ? "Switch voice model to" : "Switch speech model to"} ${m.name}`,
        run: () => { api.useModel(m.id).then((l) => setModels({ state: "ready", loaded: l })).catch(() => {}); },
      })),
  ];

  return (
    <PageMenu.Provider value={pageMenu}>
    <RecordSlot.Provider value={slot}>
    <div className={`win${collapsed && !inSide ? " collapsed" : ""}${inSide ? " in-settings" : ""}`}>
      <header className="top" data-tauri-drag-region>
        <button className="ghost side-toggle" type="button" aria-label={collapsed ? "Show sidebar" : "Hide sidebar"} title={collapsed ? "Show sidebar" : "Hide sidebar"} onClick={() => setCollapsed((c) => !c)}>
          <PanelLeft className="i" aria-hidden />
        </button>
        <span className="navs">
          <button className="ghost" type="button" aria-label="Back" title={osKeys("Back (⌘[)")} disabled={!step(trail, place, "back")} onClick={() => jump("back")}><ChevronLeft className="i" aria-hidden /></button>
          <button className="ghost" type="button" aria-label="Forward" title={osKeys("Forward (⌘])")} disabled={!step(trail, place, "forward")} onClick={() => jump("forward")}><ChevronRight className="i" aria-hidden /></button>
        </span>
        <span className="tb-title" data-tauri-drag-region>{barTitle}</span>
        <span className="end">
          <button className="ghost" type="button" aria-label={dark ? "Light mode" : "Dark mode"} title={dark ? "Light mode" : "Dark mode"} onClick={() => setTheme(dark ? "light" : "dark")}>
            {dark ? <Sun className="i" aria-hidden /> : <Moon className="i" aria-hidden />}
          </button>
          <span className="rec-slot" ref={setSlot} />
          {recFor === "elsewhere" && live && (
            <div className={`cluster${live.paused ? "" : " recording"}`}>
              <button type="button" className="live tab-num" title="Open the meeting that's recording" onClick={() => openMeeting(live.id)}><i className="lamp" />{live.paused ? "Paused" : `Recording ${api.clock(live.secs * 1000)}`}</button>
            </div>
          )}
          <button className="ghost" type="button" aria-label="More" title="More" aria-haspopup="menu" onClick={more}><Ellipsis className="i" aria-hidden /></button>
        </span>
      </header>

      <nav className="side" aria-label="Sidebar">
        {help ? <HelpNav id={help} back={fromSettings ? "Settings" : pageName} query={helpQuery} onQuery={setHelpQuery} onPick={setHelp} onClose={fromSettings ? () => jump("back") : () => setHelp(null)} onReport={() => setBug(true)} />
        : settings ? <SettingsNav tab={settings} back={fromHelp ? "Help" : pageName} query={settingsQuery} onQuery={setSettingsQuery} onTab={pickSection} onClose={leaveSettings} /> : (
        <div className="side-body">
          <button className="nav" type="button" aria-current={page === "home" ? "page" : undefined} title={collapsed ? "Home" : undefined} onClick={() => setPage("home")}>
            <House className="i" aria-hidden />Home
          </button>
          <button className="nav" type="button" aria-current={page === "notes" ? "page" : undefined} title={collapsed ? "Notes" : undefined} onClick={() => setPage("notes")}>
            <NotebookPen className="i" aria-hidden />Notes
          </button>
          <button className="nav" type="button" aria-current={page === "meetings" || page === "meeting" ? "page" : undefined} title={collapsed ? "Meetings" : undefined} onClick={() => setPage("meetings")}>
            <Users className="i" aria-hidden />Meetings
          </button>
          <button className="nav" type="button" aria-current={page === "history" ? "page" : undefined} title={collapsed ? "History" : undefined} onClick={() => setPage("history")}>
            <Clock className="i" aria-hidden />History
          </button>
          <button className="nav" type="button" aria-current={page === "ask" ? "page" : undefined} title={collapsed ? "Ask" : undefined} onClick={() => setPage("ask")}>
            <MessageCircle className="i" aria-hidden />Ask<span className="tag">{osKeys("⌘J")}</span>
          </button>
          <Workspace folders={folders} current={shown === "folder" ? folderId : null} collapsed={collapsed} onOpen={openFolder} onDelete={deletion.ask} />
          <button className="nav" type="button" aria-current={page === "trash" ? "page" : undefined} title={collapsed ? "Trash" : undefined} onClick={() => setPage("trash")}>
            <Trash2 className="i" aria-hidden />Trash
          </button>
          <button className="nav" type="button" title={collapsed ? "Settings" : undefined} onClick={() => openSettings()}>
            <Gear className="i" aria-hidden />Settings
          </button>
        </div>
        )}
        {/* The face does what Bingsu is doing: listening, writing, a giggle when it's saved (P10.4). */}
        <div className="side-foot">
          <Mascot mood={act?.mood ?? (sleepy ? "sleepy" : "idle")} giggle={act?.giggle} label="Bingsu" /><span className="word">bingsu</span>
          <button className="ghost help-btn" type="button" aria-label="Help" title="Help" aria-haspopup="menu" onClick={helpMenu}><CircleQuestionMark className="i" aria-hidden /></button>
        </div>
      </nav>

      <main className="main">
        <div className="scroll">
          {settings && <SettingsPage tab={settings} query={settingsQuery} sub={settingsSub} onSub={setSettingsSub} onClose={leaveSettings} />}
          {help && <HelpPage id={help} loaded={loaded} onClose={fromSettings ? () => jump("back") : () => setHelp(null)} onSettings={(t) => openSettings(t)} onReport={() => setBug(true)} onTour={() => setMode("tour")} />}
          <HomePage active={shown === "home"} onRecord={() => { setPage("notes"); window.dispatchEvent(new Event("bingsu:record")); }} />
          <Notes active={shown === "notes"} ready={ready} loading={models.state === "loading"} loaded={loaded} goNotes={() => go("notes")} record={recFor === "notes"} onBusy={setNoteBusy} />
          <Library active={shown === "meetings"} ready={ready} record={recFor === "meetings"} folders={folders} onOpen={(id) => openMeeting(id)} onStarted={(id) => openMeeting(id)} />
          {meetingId !== null && <MeetingView key={`meeting-${meetingId}`} id={meetingId} focusMs={focusMs} folders={folders} active={shown === "meeting"} record={recFor === "meeting"} onLive={setLive} onClosed={() => { trashed.current = meetingId; setGone({ id: meetingId, title: meetingTitle }); setPage("meetings"); }} onChooseAi={() => openSettings("ai")} />}
          {folder && <FolderPage key={`folder-${folder.id}`} folder={folder} folders={folders} active={shown === "folder"} onOpenMeeting={(id) => openMeeting(id)} onDelete={deletion.ask} />}
          <HistoryPage active={shown === "history"} onSettings={() => openSettings("dictation")} loaded={loaded} />
          <AskPage active={shown === "ask"} onOpen={(id, ms) => openMeeting(id, ms)} onChooseAi={() => openSettings("ai")} />
          <TrashPage active={shown === "trash"} />
        </div>
        <footer className="foot">
          <div className="items">
            <span className="it"><Mic className="i" aria-hidden />{input ?? "No microphone found"}</span>
            {models.state === "error" && <span className="it">{models.error}</span>}
            <DownloadNote onOpen={() => openSettings("models")} />
          </div>
          {/* Speech never leaves the Mac; Ask and summaries do when an online AI is chosen (P9.7), on every page. */}
          {online
            ? <span className="it"><Cloud className="i" aria-hidden />Speech stays on {HERE}. Answers come from {online}.</span>
            : <span className="it"><Lock className="i" aria-hidden />Processed on {HERE}</span>}
        </footer>
      </main>
      {call && (
        <div className="toast" role="status">
          <span>{call.title ? <><b>{call.title}</b> started on {call.app}.</> : <>A <b>{call.app}</b> call started.</>} Record it? Let everyone know.</span>
          <button className="btn primary" type="button" onClick={() => { setCall(null); api.startMeeting().then((id) => openMeeting(id)).catch(() => go("meetings")); }}>Record meeting</button>
          <button className="btn outline" type="button" onClick={() => setCall(null)}>Not now</button>
        </div>
      )}
      {starting && (
        <div className="toast" role="status">
          <span><b>{starting.title}</b> is starting. Record it? Let everyone know.</span>
          <button className="btn primary" type="button" onClick={() => { const e = starting; setStarting(null); api.startMeeting(undefined, e).then((id) => openMeeting(id)); }}>Record meeting</button>
          <button className="btn outline" type="button" onClick={() => setStarting(null)}>Not now</button>
        </div>
      )}
      {gone && (
        <div className="toast" role="status">
          <span>“{gone.title}” moved to Trash.</span>
          <button className="btn" type="button" onClick={() => { const g = gone; setGone(null); api.trashMeeting(g.id, false).then(() => openMeeting(g.id)); }}>Undo</button>
        </div>
      )}
      {deletion.ui}
      {bug && <BugSheet onClose={() => setBug(false)} />}
      {whatsNew && <WhatsNew onClose={() => { setWhatsNew(false); getVersion().then((v) => setSetting("seen_version", v)).catch(() => {}); }} />}
      {overlay === "palette" && <Palette commands={commands} find={findSaid} onClose={() => setOverlay(null)} />}
      {overlay === "shortcuts" && <ShortcutSheet onClose={() => setOverlay(null)} />}
    </div>
    </RecordSlot.Provider>
    </PageMenu.Provider>
  );
}

/** A download running in the background is always visible, not just in Settings (Yogurt #11). */
function DownloadNote({ onOpen }: { onOpen: () => void }) {
  const m = useModels();
  const live = Object.values(m.progress).filter((p) => ACTIVE.has(p.state) || p.state === "paused" || p.state === "error");
  if (!live.length) return null;
  const p = live[0], name = m.entry(p.id)?.name ?? p.id, pct = Math.round((100 * p.done) / Math.max(p.total, 1));
  const what = p.state === "paused" ? `${name} paused at ${pct}%` : p.state === "error" ? `${name} didn't finish downloading` : `Downloading ${name} · ${pct}%`;
  return (
    <button className="it dl-note" type="button" onClick={onOpen} title="Open Settings → Models">
      <Download className="i" aria-hidden />{what}{live.length > 1 ? ` and ${live.length - 1} more` : ""}
    </button>
  );
}
