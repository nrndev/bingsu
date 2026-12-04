// Dev only: lets the UI run in a plain browser with fake Rust replies, so screens can be checked
// without the native window. Never bundled: main.tsx imports it only when import.meta.env.DEV is
// true and Tauri isn't present. URL flags: ?setup ?empty ?faint ?broken ?slow ?cal ?novoice ?nomic ?recheck
import { emit } from "@tauri-apps/api/event";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import catalog from "../src-tauri/catalog.json";
import { cleanName } from "./folderRules";
import { OS } from "./platform";

let calLinked = false;

const params = new URLSearchParams(location.search);
const kv = new Map<string, unknown>([
  ["notes", params.has("empty") ? [] : [
    { id: "a", kind: "dictated", text: "Remind me to send the invoice on Friday morning.", created_at: Date.now() - 600_000, stats: { audio_secs: 3.2, process_ms: 210, model: "Moonshine base", audio: true } },
    { id: "b", kind: "typed", text: "Pick up strawberries and condensed milk for the bingsu.", created_at: Date.now() - 86_400_000 },
  ]],
  ["voice", "bria"],
  ["setup_done", !params.has("setup")],
  // What's New shows once per version; ?whatsnew shows it as after an update.
  ["seen_version", params.has("whatsnew") ? "0.1.0" : "0.2.0"],
  ["languages", ["en", "hi"]],
  ["profile", { noise_db: -62, loudness_db: -24, pitch_low: 105, pitch_high: 180, pace: 2.6, gate_rms: 0.006, pause_secs: 0.9 }],
]);
// Folders (v1.8): an in-memory store with Rust's rules (db.rs). Acme holds meetings 2 and 3, Hiring
// holds 3, Launch (🚀) is empty; Design review (1) is in none. ?empty has no folders, ?folders50 has 50.
type MockFolder = { id: number; name: string; icon: string | null; color?: string | null; position: number };
const folderList: MockFolder[] = params.has("empty") ? [] : params.has("folders50")
  ? Array.from({ length: 50 }, (_, i) => ({ id: i + 1, name: `Folder ${i + 1}`, icon: null, position: i }))
  : [{ id: 1, name: "Acme", icon: "briefcase", color: "blue", position: 0 }, { id: 2, name: "Hiring", icon: "handshake", color: "orange", position: 1 }, { id: 3, name: "Launch", icon: "🚀", color: null, position: 2 }];
let nextFolder = folderList.length + 1;
const deletedDictations = new Set<string>();
type MockNote = { id: string; kind: string; text: string; created_at: number; stats?: unknown };
const mockNotes = () => kv.get("notes") as MockNote[];
const trashedNotes = new Map<string, number>(); // note id → when it went to the Trash
const filings = new Set<string>(params.has("empty") || params.has("folders50") ? [] : ["1:2", "1:3", "2:3"]); // folder:meeting
const trashedMeetings = new Set<number>();
const byPosition = () => [...folderList].sort((x, y) => x.position - y.position);
const foldersOf = (mid: number) => byPosition().filter((f) => filings.has(`${f.id}:${mid}`)).map((f) => f.id);
const withFolders = <T extends { id: number }>(m: T) => ({ ...m, folders: foldersOf(m.id) });
const asFolder = (f: MockFolder) => ({ ...f, count: MEETINGS.filter((m) => !trashedMeetings.has(m.id) && filings.has(`${f.id}:${m.id}`)).length });
const folderById = (id: number) => { const f = folderList.find((x) => x.id === id); if (!f) throw "That folder is gone."; return f; };
const folderName = (raw: string, self: number | null) => { const r = cleanName(raw, folderList, self); if ("error" in r) throw r.error; return r.name; };
const foldersChanged = () => emit("folders-changed");

function homeEvents() {
  const day = (n: number, h: number) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - n, h).getTime(); };
  const out: { at: number; words: number; secs: number; app: string | null; kind: string }[] = [];
  for (let n = 13; n >= 0; n--) out.push({ at: day(n, 9), words: 60, secs: 24, app: "Slack", kind: "dictation" }, { at: day(n, 11), words: 60, secs: 24, app: "Mail", kind: "dictation" });
  for (let n = 40; n >= 16; n -= 2) out.push({ at: day(n, 10), words: 100, secs: 40, app: "Notes", kind: "dictation" });
  return [...out, ...added].sort((x, y) => x.at - y.at);
}
// A test can add a dictation, as the hotkey would: window.__dictate(words, app).
const added: { at: number; words: number; secs: number; app: string | null; kind: string }[] = [];
(window as unknown as { __dictate: (words: number, app: string) => void }).__dictate = (words, app) => {
  added.push({ at: Date.now(), words, secs: words / 2.5, app, kind: "dictation" });
  emit("activity-changed");
};
const MEETINGS = [{ id: 1, title: "Design review", started_at: Date.now() - 3_600_000, ended_at: Date.now() - 1_800_000, status: "finished", notes: "Ask about the budget", summary: null, trashed_at: null, preview: "Let's move the launch to Friday. Sounds good to me." }, { id: 2, title: "Customer call with Acme", started_at: Date.now() - 2 * 86_400_000, ended_at: Date.now() - 2 * 86_400_000 + 1_800_000, status: "finished", notes: "", summary: null, trashed_at: null, preview: "Pricing and the pilot timeline." }, { id: 3, title: "Interview: design lead", started_at: Date.now() - 3 * 86_400_000, ended_at: Date.now() - 3 * 86_400_000 + 3_000_000, status: "finished", notes: "", summary: null, trashed_at: null, preview: "Portfolio walkthrough." }];
const LINES = [
  { id: 1, meeting_id: 1, track: "them", start_ms: 4000, end_ms: 7000, text: "Let's move the launch to Friday afternoon.", hidden: false },
  { id: 2, meeting_id: 1, track: "me", start_ms: 8000, end_ms: 9500, text: "Sounds good to me.", hidden: false },
  { id: 3, meeting_id: 1, track: "me", start_ms: 4200, end_ms: 7300, text: "let's move the launch to friday afternoon after the review", hidden: true },
  { id: 4, meeting_id: 1, track: "them", start_ms: 11000, end_ms: 14500, text: "I think the budget needs a second look before we decide.", hidden: false },
];
const installed = new Set(["moonshine-base-en", "pocket-tts"]);
const loaded = (speech = "moonshine-base-en", voice = "pocket-tts") => ({
  needs_setup: false, stt_id: speech, stt_model: catalog.models.find((m) => m.id === speech)?.name ?? speech,
  tts_id: voice, tts_model: "Pocket TTS", voices: params.has("novoice") ? [] : ["bria", "arlo", "juniper"], has_speed: params.has("speed"), load_ms: 540,
});

// A fake download that ticks to 100% over a few seconds.
function fakeDownload(id: string) {
  const total = catalog.models.find((m) => m.id === id)?.bytes ?? 1e8;
  let done = 0;
  const t = setInterval(() => {
    done = Math.min(total, done + total / 12);
    const state = done >= total ? "done" : "downloading";
    if (state === "done") { installed.add(id); clearInterval(t); }
    emit("download", { id, state, done, total, error: null });
  }, 400);
}

let noteTimer: ReturnType<typeof setInterval> | undefined;
let monitorTimer: ReturnType<typeof setInterval> | undefined;
let stopMonitor = () => {};
// ?hostile (SECURITY.md): every text that comes from outside (what people said, calendar invites,
// AI answers, AI app names) carries markup, script links, Markdown tricks, RTL overrides and one
// endless word. e2e/security.spec.ts checks none of it runs, becomes elements, or widens the page.
const EVIL = [`<img src=x onerror="window.__pwned='img'">`, `<script>window.__pwned='script'</script>`, `javascript:window.__pwned='link'`,
  `**<b onmouseover="window.__pwned='md'">bold</b>** [1](javascript:window.__pwned='md') <a href="javascript:window.__pwned='a'">a</a>`,
  `"><svg onload="window.__pwned='svg'"></svg><iframe src="javascript:window.__pwned='frame'">`, "\u202Egnp.exe\u202C \u2067rtl\u2069", "W".repeat(2000)].join(" ");
const evilEvent = { id: EVIL, title: EVIL, start: Date.now() + 600_000, end: Date.now() + 3_600_000, calendar: EVIL, color: `#3E7BD6"><img src=x onerror="window.__pwned='color'">`, attendees: [{ name: EVIL, email: `${EVIL}@example.com` }] };
const evilMeeting = { ...MEETINGS[0], title: EVIL, notes: EVIL, preview: EVIL, summary: `## ${EVIL}\n- **${EVIL}** [1]\n${EVIL}`, event: JSON.stringify(evilEvent) };
const HOSTILE: Record<string, () => unknown> = {
  notes_list: () => [{ id: "a", kind: "typed", text: EVIL, created_at: Date.now() }],
  meetings: () => [evilMeeting],
  meeting: () => ({ meeting: evilMeeting, lines: LINES.map((l) => ({ ...l, text: EVIL })), has_audio: false }),
  search: () => [{ kind: "meeting", id: "1", title: EVIL, snippet: `[${EVIL}]` }, { kind: "note", id: "a", title: "", snippet: EVIL }],
  dictations_list: () => [{ id: "d1", text: EVIL, app: EVIL, created_at: Date.now(), audio_secs: 3, has_audio: false }],
  calendar_events: () => ({ events: [evilEvent], updated: Date.now() }),
  mcp_state: () => ({ on: true, clients: [EVIL], command: "/Applications/Bingsu.app/Contents/MacOS/bingsu --mcp" }),
  ask: () => {
    emit("ask-sources", { excerpts: [{ n: 1, meeting_id: 1, title: EVIL, started_at: Date.now(), start_ms: 4000, text: EVIL }] });
    setTimeout(() => emit("ask-token", `## ${EVIL}\n- **${EVIL}** [1]`), 0);
    return new Promise((r) => setTimeout(() => r("done"), 100));
  },
};
mockIPC((cmd, args) => {
  const a = (args ?? {}) as Record<string, unknown>;
  if (params.has("hostile") && HOSTILE[cmd]) return HOSTILE[cmd]();
  switch (cmd) {
    case "load_models":
      if (params.has("broken")) throw "Couldn't load Moonshine base from ~/models/moonshine-base-en: the folder is missing.";
      return new Promise((r) => setTimeout(() => r(loaded()), params.has("slow") ? 4000 : 300));
    case "use_model": installed.add(a.id as string); return loaded(a.id as string);
    case "models_state":
      return { catalog, installed: [...installed].map((id) => ({ id, bytes_on_disk: 2.2e8, verified: true, outdated: false })), own: [{ id: "my-whisper-ft", family: "Whisper", bytes_on_disk: 2.1e8 }], downloads: [], models_dir: "/Users/you/Library/Application Support/app.bingsu/models", free_bytes: 1.08e11 };
    case "download_model": fakeDownload(a.id as string); return null;
    case "pause_download": case "cancel_download": case "delete_model": return null;
    case "network_hosts":
      return [{ host: "github.com", why: "Model downloads from sherpa-onnx's releases" }, { host: "*.githubusercontent.com", why: "GitHub's file storage, where those downloads come from" }, { host: "huggingface.co", why: "Pocket TTS voice clips you download" }, { host: "*.hf.co", why: "Hugging Face's file storage for those clips" }];
    case "devices": return { input: "MacBook Pro Microphone", output: "MacBook Pro Speakers", inputs: ["MacBook Pro Microphone", "AirPods Pro"], default_input: "MacBook Pro Microphone" };
    case "check_sentences": return ["The quick brown fox jumps over the lazy dog.", "Please remind me to call the dentist on Thursday afternoon.", "Strawberry shaved ice tastes best on a hot summer day."];
    case "start_recording": return null;
    case "stop_recording":
      if (params.has("faint")) throw "Didn't hear you. Check the mic in Settings → Dictation.";
      return new Promise((r) => setTimeout(() => r({ text: "This is what you said, written down on this Mac.", audio_secs: 4.1, process_ms: 180, model: "Moonshine base" }), 400));
    case "stop_voice_check":
      return { profile: kv.get("profile"), advice: null, sentences: [] };
    case "test_models":
      return (a.ids as string[]).map((id, i) => ({ id, errors: i * 2, words: 29, rtf: 0.02 + i * 0.03, heard: "", hardware: "macos · Apple M5 · 10 cores" }));
    case "speak": {
      let played = 0;
      const t = setInterval(() => {
        played += 0.5;
        const ended = played >= 4;
        emit("speech", { state: ended ? "ended" : "playing", played_secs: played, total_secs: played > 1 ? 4 : null });
        if (ended) clearInterval(t);
      }, 500);
      return { audio_secs: 1.2, process_ms: 380, model: "Pocket TTS", voice: a.voice };
    }
    case "save_speech": return { audio_secs: 4, process_ms: 600, model: "Pocket TTS", voice: a.voice };
    case "stop_speaking": return null;
    case "diagnostics": return "Bingsu 1.2.0 (mock)";
    case "update_model": return null;
    case "accessibility_status": return !params.has("noax");
    case "hotkey": return OS === "mac" ? "super+KeyB" : "ctrl+shift+Space";
    case "set_hotkey": case "set_tray_visible": return null;
    case "plugin:autostart|is_enabled": return false;
    // Notes as Rust keeps them (db.rs): deleting moves one to the Trash, saving it again takes it back out.
    case "notes_list": return mockNotes().filter((n) => !trashedNotes.has(n.id));
    case "note_save": {
      const n = a.note as MockNote, list = mockNotes(), i = list.findIndex((x) => x.id === n.id);
      kv.set("notes", i < 0 ? [n, ...list] : list.map((x) => (x.id === n.id ? n : x)));
      trashedNotes.delete(n.id);
      return null;
    }
    case "note_delete": trashedNotes.set(a.id as string, Date.now()); return null;
    case "notes_trashed": return mockNotes().filter((n) => trashedNotes.has(n.id)).map((n) => ({ ...n, trashed_at: trashedNotes.get(n.id) }));
    case "note_restore": trashedNotes.delete(a.id as string); emit("notes-changed"); return null;
    case "note_delete_forever": trashedNotes.delete(a.id as string); kv.set("notes", mockNotes().filter((n) => n.id !== a.id)); return null;
    case "meetings": return params.has("empty") ? [] : MEETINGS.filter((m) => trashedMeetings.has(m.id) === !!a.trashed).map(withFolders);
    case "meeting": return { meeting: withFolders(MEETINGS.find((m) => m.id === a.id) ?? MEETINGS[0]), lines: LINES, has_audio: true };
    case "folders": return byPosition().map(asFolder);
    case "create_folder": {
      const f = { id: nextFolder++, name: folderName(a.name as string, null), icon: (a.icon as string | null) ?? null, color: (a.color as string | null) ?? null, position: folderList.length };
      folderList.push(f);
      if (a.meetingId != null) filings.add(`${f.id}:${a.meetingId}`);
      foldersChanged();
      return asFolder(f);
    }
    case "rename_folder": { const f = folderById(a.id as number); f.name = folderName(a.name as string, f.id); foldersChanged(); return asFolder(f); }
    case "set_folder_icon": { const f = folderById(a.id as number); f.icon = (a.icon as string | null) ?? null; f.color = (a.color as string | null) ?? null; foldersChanged(); return asFolder(f); }
    case "move_folder": {
      const list = byPosition(), f = folderById(a.id as number);
      list.splice(list.indexOf(f), 1);
      list.splice(Math.max(0, Math.min(list.length, a.to as number)), 0, f);
      list.forEach((x, k) => { x.position = k; });
      foldersChanged();
      return byPosition().map(asFolder);
    }
    case "delete_folder": {
      const f = folderById(a.id as number);
      folderList.splice(folderList.indexOf(f), 1);
      for (const k of [...filings]) if (k.startsWith(`${f.id}:`)) filings.delete(k);
      byPosition().forEach((x, k) => { x.position = k; });
      foldersChanged();
      return null;
    }
    case "file_meeting": {
      folderById(a.folderId as number);
      if (a.filed) filings.add(`${a.folderId}:${a.meetingId}`); else filings.delete(`${a.folderId}:${a.meetingId}`);
      foldersChanged();
      return foldersOf(a.meetingId as number);
    }
    case "meeting_folders": return foldersOf(a.meetingId as number);
    case "folder_meetings": {
      folderById(a.folderId as number);
      const q = ((a.query as string | null) ?? "").trim().toLowerCase();
      return MEETINGS.filter((m) => !trashedMeetings.has(m.id) && filings.has(`${a.folderId}:${m.id}`) && (!q || `${m.title} ${m.preview} ${m.notes}`.toLowerCase().includes(q))).map(withFolders);
    }
    case "trash_meeting": if (a.trashed) trashedMeetings.add(a.id as number); else trashedMeetings.delete(a.id as number); foldersChanged(); return null;
    case "delete_meeting": { const m = MEETINGS.findIndex((x) => x.id === a.id); if (m >= 0) MEETINGS.splice(m, 1); for (const k of [...filings]) if (k.endsWith(`:${a.id}`)) filings.delete(k); foldersChanged(); return null; }
    // Home (v1.8): numbers whose totals are easy to check by hand.
    //   The last 14 days, today included: two dictations a day of 60 words in 24 s (150 wpm), Slack then Mail.
    //   15 days ago: nothing, so the streak is 14. Days 16–40 ago, every other day: 100 words in 40 s in Notes.
    //   Total 2,980 words in 1,192 s; 41 dictations. ?empty has none; ?nodict has meetings only.
    case "home_stats": {
      const dict = params.has("empty") || params.has("nodict") ? [] : homeEvents();
      const sum = (k: "words" | "secs") => dict.reduce((x, e) => x + e[k], 0);
      return {
        events: dict.filter((e) => e.at >= (a.sinceMs as number)),
        total: { words: sum("words"), secs: sum("secs"), count: dict.length },
        meetings: params.has("empty") ? { count: 0, total_ms: 0, me_ms: 0, them_ms: 0, starts: [] }
          : { count: 3, total_ms: 5_400_000, me_ms: 420_000, them_ms: 580_000, starts: [Date.now() - 3_600_000, Date.now() - 10 * 86_400_000, Date.now() - 20 * 86_400_000] },
      };
    }
    case "permissions": return { microphone: params.has("nomic") ? "not-asked" : "allowed", accessibility: !params.has("noax"), calendar: params.has("cal") ? "allowed" : "not-asked" };
    case "bug_report": return `Bingsu 0.2.0 · macOS 26.1 (Apple silicon)\nSpeech: Moonshine base · Voice: Pocket TTS\nAllowed: microphone · Not allowed: accessibility\n3 folders · 3 meetings · 2 notes${a.includeLog ? "\nRecent log, no transcripts (2 lines):\n[09:41:02] hotkey: ctrl+shift+space\n[09:41:03] loaded Moonshine base in 353 ms" : ""}`;
    case "active_meeting": return params.has("live") ? { id: 1, secs: 754, paused: false, errors: [] } : null;
    case "start_meeting": return 1;
    case "search": return [{ kind: "meeting", id: "1", title: "Design review", snippet: "Let's move the [launch] to Friday" }, { kind: "note", id: "a", title: "", snippet: "Remind me to send the [invoice]" }];
    case "storage_counts": return { notes: 2, meetings: 1, audio_bytes: 2.3e8 };
    case "rename_meeting": case "set_meeting_notes": case "export_meeting": case "pause_meeting": case "finish_meeting": case "delete_everything": return null;
    case "llm_state": return { engine: params.has("llm"), model_id: params.has("llm") ? "gemma-4-e4b" : null, ready: params.has("llm"), running: false, ram_gb: 24, recommended: "gemma-4-e4b" };
    case "ask": {
      emit("ask-sources", { excerpts: [{ n: 1, meeting_id: 1, title: "Design review", started_at: Date.now() - 3_600_000, start_ms: 4000, text: "Them: Let's move the launch to Friday afternoon.\nYou: Sounds good to me." }] });
      const words = "You agreed to move the launch to Friday afternoon [1].".split(" ");
      words.forEach((w, i) => setTimeout(() => emit("ask-token", (i ? " " : "") + w), 80 * i));
      return new Promise((r) => setTimeout(() => r("done"), 80 * words.length + 50));
    }
    case "summarize": return "";
    case "ai_state": {
      const choice = (kv.get("ai") as string | undefined) ?? (params.has("llm") ? "own" : params.has("noai") ? null : "claude");
      return { choice, model: kv.get("ai_model") ?? null, options: [
        { id: "own", name: "Bingsu's own model", company: null, found: params.has("llm"), detail: params.has("llm") ? "Gemma 4 E4B · downloaded" : "Not downloaded", models: [] },
        { id: "claude", name: "Claude Code", company: "Anthropic", found: true, detail: "Version 2.1.222", models: [] },
        { id: "codex", name: "Codex", company: "OpenAI", found: true, detail: "Version 0.158.0", models: [] },
        { id: "lmstudio", name: "LM Studio", company: null, found: true, detail: "3 models running", models: ["qwen3-8b", "gemma-3-12b", "llama-3.2-3b"] },
        { id: "ollama", name: "Ollama", company: null, found: false, detail: "Not running", models: [] },
      ] };
    }
    case "set_ai": kv.set("ai", a.id); kv.set("ai_model", a.model); return null;
    case "stop_ask": return null;
    case "start_note": {
      // Words arrive at each pause, as the real recorder sends them (P10.1).
      const words = "Remind me to send the invoice on Friday and ask Priya for the signed copy before the review".split(" ");
      let n = 0;
      noteTimer = setInterval(() => { n = Math.min(words.length, n + 4); emit("note-text", { id: "live1", text: words.slice(0, n).join(" ") }); }, 1200);
      return "live1";
    }
    case "stop_note": clearInterval(noteTimer); return { id: "live" + Date.now(), text: "Remind me to send the invoice on Friday and ask Priya for the signed copy before the review.", audio_secs: 7.2, process_ms: 640, model: "Moonshine base" };
    case "audio_paths": return a.kind === "meeting" ? ["/Users/you/Library/Application Support/app.bingsu/meetings/1/me.wav"] : [];
    case "dictations_list": return (params.has("empty") ? [] : [
      { id: "d1", text: "Sounds good, let's move the review to Thursday at three and I'll send the notes after.", app: "Slack", created_at: Date.now() - 1_200_000, audio_secs: 7, has_audio: true },
      { id: "d2", text: "Hi Dana, thanks for the quick turnaround. The yearly plans can go first on the pricing page.", app: "Mail", created_at: Date.now() - 3_600_000, audio_secs: 11, has_audio: true },
      { id: "d3", text: "Pick up strawberries and condensed milk on the way home.", app: null, created_at: Date.now() - 90_000_000, audio_secs: 4, has_audio: false },
    ]).filter((d) => !deletedDictations.has(d.id));
    case "dictation_delete": deletedDictations.add(a.id as string); return null;
    case "dictation_to_note": return { id: "x", kind: "dictated", text: "", created_at: Date.now(), stats: null };
    case "mcp_state": return { on: !!kv.get("ai_apps"), clients: kv.get("ai_apps") ? ["claude-ai", "codex-mcp-client"] : [], command: "/Applications/Bingsu.app/Contents/MacOS/bingsu --mcp" };
    case "set_ai_apps": kv.set("ai_apps", a.on); return null;
    case "call_state": return { supported: !params.has("oldmac") };
    case "account_name": return "Sam";
    case "calendar_state": {
      const st = params.has("cal") ? { status: "authorized", on: true, calendars: [{ id: "w", title: "Work", color: "#3E7BD6" }, { id: "p", title: "Personal", color: "#2F8F6B" }], selected: [], updated: Date.now() - 120_000 } : { status: "notDetermined", on: false, calendars: [], selected: [], updated: 0 };
      // Windows and Linux (?os=) read a pasted calendar link instead of the Mac's calendars.
      if (OS === "mac") return { source: "mac", ...st };
      return calLinked || params.has("cal") ? { source: "link", status: "authorized", on: true, calendars: [], selected: [], updated: Date.now() - 120_000 } : { source: "link", status: "notDetermined", on: false, calendars: [], selected: [], updated: 0 };
    }
    case "calendar_link": {
      const link = String(a.link ?? "");
      if (!/^(https|webcal):\/\//.test(link)) throw "Bingsu only reads calendar addresses that start with https://.";
      if (!/\.ics(\?|$)/.test(link)) throw "That address isn't a calendar. Copy the iCal address, not the page's address.";
      calLinked = true;
      return "authorized";
    }
    case "calendar_events": {
      const t = new Date(); t.setMinutes(0, 0, 0);
      const at = (h: number, len: number, title: string, people: string[]) => ({ id: title, title, start: t.getTime() + h * 3_600_000, end: t.getTime() + h * 3_600_000 + len * 60_000, calendar: "Work", color: "#3E7BD6", attendees: people.map((n) => ({ name: n, email: n.split(" ")[0].toLowerCase() + "@example.com" })) });
      return { events: [at(-2, 30, "Standup", ["Priya Rao", "Sam Lee"]), at(0.2, 45, "Design review", ["Priya Rao", "Sam Lee", "Ana Diaz", "Bo Chen"]), at(3, 60, "Hiring sync", ["Ana Diaz"]), at(26, 30, "1:1 with Sam", ["Sam Lee"])], updated: Date.now() };
    }
    case "calendar_connect": return "authorized";
    case "calendar_disconnect": calLinked = false; return null;
    case "calendar_select": return null;
    case "plugin:store|load": case "plugin:store|get_store": return 1;
    case "plugin:store|get": return [kv.get(a.key as string), kv.has(a.key as string)];
    case "plugin:store|set": kv.set(a.key as string, a.value); emit("store://change", { path: "settings.json", resourceId: 1, key: a.key, value: a.value, exists: true }); return null;
    // The Settings window (P10.5): in the browser it replaces the page.
    case "monitor": {
      const ch = a.onLevel as { onmessage: (n: number) => void };
      clearInterval(monitorTimer);
      monitorTimer = setInterval(() => ch.onmessage(0.25 + Math.random() * 0.5), 100);
      return new Promise<boolean>((done) => { stopMonitor = () => { clearInterval(monitorTimer); done(true); }; });
    }
    case "stop_monitor": stopMonitor(); return null;
    case "mic_status": return params.has("nomic") ? "notDetermined" : "authorized";
    case "ask_accessibility": return false;
    case "plugin:dialog|save": return "/Users/you/Desktop/Bingsu note.wav";
    case "plugin:app|version": return "0.2.0";
    case "plugin:path|resolve_directory": return "/Users/you/Library/Application Support/app.bingsu";
    default: return null;
  }
}, { shouldMockEvents: true });
mockWindows(location.hash.startsWith("#settings") ? "settings" : "main");
// The real window has macOS's traffic lights in its title bar, centred 27 pt down (tao's y is the
// buttons' centre). The browser has none, so draw stand-ins and the space reads as it will.
const lights = document.createElement("style");
lights.textContent = [[".top, .onb-top", 18, 21]].map(([sel, x, y]) => `${String(sel).split(", ").map((s) => `${s}::before`).join(", ")} { content: ""; position: absolute; left: ${x}px; top: ${y}px; width: 52px; height: 12px;
  background: radial-gradient(circle at 6px 6px, #FF5F57 5.5px, transparent 6px), radial-gradient(circle at 26px 6px, #FEBC2E 5.5px, transparent 6px), radial-gradient(circle at 46px 6px, #28C840 5.5px, transparent 6px); }
  ${sel} { position: relative; }`).join("\n");
if (OS === "mac") document.head.append(lights);
// ?recheck opens the voice check, as Settings → Dictation → Check again does.
if (params.has("recheck")) setTimeout(() => emit("voice-recheck"), 800);
// ?call: a Zoom call takes the microphone; ?call=Weekly%20sync: one that's on the calendar.
if (params.has("call")) setTimeout(() => emit("call-started", { key: "app:us.zoom.xos", app: "Zoom", title: params.get("call") || null }), 800);
// The real app turns a file path into an asset URL; the mock just needs something playable-looking.
(window as unknown as { __TAURI_INTERNALS__: { convertFileSrc: (p: string) => string } }).__TAURI_INTERNALS__.convertFileSrc = (p) => `asset://localhost${p}`;
// The real ⋯ is a native macOS menu (titlebar.tsx), which a browser can't show: draw a stand-in
// with the same items, so the preview and the UI tests can open it and pick from it.
window.__bingsuMenu = (items, at) => {
  document.querySelector(".mock-menu")?.remove();
  const menu = Object.assign(document.createElement("div"), { className: "mock-menu" });
  menu.setAttribute("role", "menu");
  const close = () => { menu.remove(); removeEventListener("pointerdown", outside, true); removeEventListener("keydown", esc, true); };
  const outside = (e: Event) => { if (!menu.contains(e.target as Node)) close(); };
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
  // A submenu's items follow its name, indented; ticked choices are menuitemcheckbox.
  const add = (list: typeof items, depth: number) => list.forEach((item) => {
    if (item === "-") { menu.append(Object.assign(document.createElement("hr"), { role: "separator" })); return; }
    if (item.items) {
      const h = Object.assign(document.createElement("div"), { className: "mock-sub", textContent: item.text });
      h.setAttribute("role", "presentation");
      menu.append(h);
      add(item.items, depth + 1);
      return;
    }
    const b = Object.assign(document.createElement("button"), { type: "button", textContent: item.text, disabled: item.enabled === false });
    b.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemcheckbox");
    if (item.checked !== undefined) { b.setAttribute("aria-checked", String(item.checked)); if (item.checked) b.dataset.tick = "✓"; }
    b.style.paddingLeft = `${10 + depth * 14}px`;
    b.onclick = () => { close(); item.run?.(); };
    menu.append(b);
  });
  add(items, 0);
  document.body.append(menu);
  menu.style.left = `${Math.min(at.x, innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.max(8, Math.min(at.y, innerHeight - menu.offsetHeight - 8))}px`; // up, if there's no room below
  addEventListener("pointerdown", outside, true);
  addEventListener("keydown", esc, true);
};
const menuStyle = document.createElement("style");
menuStyle.textContent = `.mock-menu { position: fixed; z-index: 100; min-width: 180px; padding: 5px; border-radius: 8px; background: var(--float); box-shadow: 0 0 0 .5px rgb(0 0 0 / .2), 0 10px 30px rgb(0 0 0 / .18); display: grid; }
  .mock-menu button { height: 22px; padding: 0 10px; border: 0; border-radius: 4px; background: none; text-align: left; font-size: 13px; color: var(--ink); }
  .mock-menu button:hover:not(:disabled) { background: #0A63D6; color: #fff; }
  .mock-menu button:disabled { opacity: .35; }
  .mock-menu hr { margin: 5px 10px; border: 0; border-top: 1px solid var(--line); }
  .mock-menu .mock-sub { height: 22px; padding: 0 10px; font-size: 12px; font-weight: 600; color: var(--muted); line-height: 22px; }
  .mock-menu button[data-tick]::before { content: attr(data-tick); position: absolute; margin-left: -12px; }`;
document.head.append(menuStyle);
