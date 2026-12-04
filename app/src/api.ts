// Typed wrappers for the Rust commands (PRD 10.5). Field names stay snake_case, as Rust sends them.
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { MAC, WINDOWS } from "./platform";

export type Loaded = {
  needs_setup: boolean;
  stt_id: string | null;
  stt_model: string | null;
  tts_id: string | null;
  tts_model: string | null;
  voices: string[];
  has_speed: boolean;
  load_ms: number;
};
export type Devices = { input: string | null; output: string | null; inputs: string[]; default_input: string | null };
export type Transcript = { text: string; audio_secs: number; process_ms: number; model: string };
export type Spoken = { audio_secs: number; process_ms: number; model: string; voice: string };

export type VoiceMeta = { name: string; sid?: number; file?: string; lang?: string };
export type Entry = {
  id: string;
  role: "speech" | "voice" | "engine" | "llm";
  min_ram_gb?: number | null;
  name: string;
  family: string;
  languages: string[];
  description: string;
  license: string;
  speed: string;
  curated: boolean;
  url: string;
  bytes: number;
  sha256: string | null;
  voices: VoiceMeta[];
  has_speed: boolean;
  note: string | null;
};
export type Picks = { recommended: string; faster: string; accurate: string; voice: string };
export type Catalog = { synced: string; models: Entry[]; picks: Record<string, Picks> };
export type Progress = { id: string; state: "queued" | "downloading" | "verifying" | "unpacking" | "done" | "paused" | "cancelled" | "error"; done: number; total: number; error: string | null };
export type ModelsState = {
  catalog: Catalog;
  installed: { id: string; bytes_on_disk: number; verified: boolean; outdated: boolean }[];
  own: { id: string; family: string; bytes_on_disk: number }[];
  downloads: Progress[];
  models_dir: string;
  free_bytes: number | null;
};
export type Profile = { noise_db: number; loudness_db: number; pitch_low: number; pitch_high: number; pace: number; gate_rms: number; pause_secs: number };
export type CheckResult = { profile: Profile; advice: string | null; sentences: string[] };
export type Accuracy = { id: string; errors: number; words: number; rtf: number; heard: string; hardware: string };
export type Host = { host: string; why: string };

export const loadModels = () => invoke<Loaded>("load_models");
export const useModel = (id: string) => invoke<Loaded>("use_model", { id });
export const modelsState = () => invoke<ModelsState>("models_state");
export const downloadModel = (id: string) => invoke<void>("download_model", { id });
export const pauseDownload = (id: string) => invoke<void>("pause_download", { id });
export const cancelDownload = (id: string) => invoke<void>("cancel_download", { id });
export const deleteModel = (id: string) => invoke<void>("delete_model", { id });
export const updateModel = (id: string) => invoke<void>("update_model", { id });
export const diagnostics = () => invoke<string>("diagnostics");
export const networkHosts = () => invoke<Host[]>("network_hosts");
export const devices = () => invoke<Devices>("devices");
export const checkSentences = () => invoke<string[]>("check_sentences");

export function startRecording(onLevel: (level: number) => void, check = false) {
  const channel = new Channel<number>();
  channel.onmessage = onLevel;
  return invoke<void>("start_recording", { onLevel: channel, check });
}

// ---------- The Settings window (P10.5) ----------
export type SettingsTab = "general" | "dictation" | "meetings" | "calendar" | "models" | "ai" | "apps" | "privacy" | "storage" | "about";
/** A live level from the mic or the computer's sound until stopMonitor; resolves to whether anything was heard. */
export function monitor(source: "mic" | "system", onLevel: (level: number) => void) {
  const channel = new Channel<number>();
  channel.onmessage = onLevel;
  return invoke<boolean>("monitor", { source, onLevel: channel });
}
export const stopMonitor = () => invoke<void>("stop_monitor");
export const askAccessibility = () => invoke<boolean>("ask_accessibility");
/** The voice check in words (P10.4); the numbers stay behind a disclosure. */
export function voiceWords(p: Profile) {
  const room = p.noise_db < -50 ? "Quiet room" : p.noise_db < -38 ? "Some background noise" : "Noisy room";
  const pace = p.pace < 2.2 ? "relaxed pace" : p.pace < 3.2 ? "steady pace" : "quick pace";
  return `${room}, ${pace}. ${p.pause_secs >= 0.9 ? "Bingsu waits a beat at pauses." : "Bingsu keeps up with short pauses."}`;
}
export const micStatus = () => invoke<"authorized" | "denied" | "restricted" | "notDetermined">("mic_status");

// ---------- Long recordings and listening back (Phase 10) ----------
export type NoteDone = { id: string; text: string; audio_secs: number; process_ms: number; model: string };
/** Records a note with no length limit; its words arrive as `note-text` events. Returns the note's id. */
export function startNote(onLevel: (level: number) => void) {
  const channel = new Channel<number>();
  channel.onmessage = onLevel;
  return invoke<string>("start_note", { onLevel: channel });
}
export const stopNote = () => invoke<NoteDone>("stop_note");
/** The audio files of a note, dictation or meeting that are still kept; empty if the audio was deleted. */
export const audioPaths = (kind: "note" | "dictation" | "meeting", id: string) => invoke<string[]>("audio_paths", { kind, id });
export type Dictation = { id: string; text: string; app: string | null; created_at: number; audio_secs: number; has_audio: boolean };
export const dictationsList = () => invoke<Dictation[]>("dictations_list");
export const dictationDelete = (id: string) => invoke<void>("dictation_delete", { id });
export const dictationToNote = (id: string) => invoke<DbNote>("dictation_to_note", { id });
export const stopVoiceCheck = () => invoke<CheckResult>("stop_voice_check");
export const testModels = (ids: string[]) => invoke<Accuracy[]>("test_models", { ids });
export const speak = (text: string, voice: string, speed = 1) => invoke<Spoken>("speak", { text, voice, speed });
export const stopSpeaking = () => invoke<void>("stop_speaking");
export const saveSpeech = (text: string, voice: string, speed: number, path: string) =>
  invoke<Spoken>("save_speech", { text, voice, speed, path });

export const accessibilityStatus = () => invoke<boolean>("accessibility_status");
export const hotkey = () => invoke<string>("hotkey");
export const setHotkey = (hotkey: string) => invoke<void>("set_hotkey", { hotkey });
export const setTrayVisible = (visible: boolean) => invoke<void>("set_tray_visible", { visible });

/** "ctrl+shift+Space" as keycaps: ⌃ ⇧ Space on a Mac, Ctrl Shift Space elsewhere; "super+KeyB" as ⌘ B. */
export const keycaps = (hotkey: string) =>
  hotkey.split("+").map((k) => (MAC
    ? { ctrl: "⌃", control: "⌃", shift: "⇧", alt: "⌥", option: "⌥", super: "⌘", cmd: "⌘", command: "⌘", cmdorctrl: "⌘" }
    : { ctrl: "Ctrl", control: "Ctrl", shift: "Shift", alt: "Alt", option: "Alt", super: WINDOWS ? "Win" : "Super", cmd: "Ctrl", command: "Ctrl", cmdorctrl: "Ctrl" }
  )[k.toLowerCase()] ?? cap(k.replace(/^Key|^Digit/, "")));

// ---------- Notes and meetings (Phase 6) ----------
export type DbNote = { id: string; kind: string; text: string; created_at: number; stats: unknown | null };
export type TrashedNote = DbNote & { trashed_at: number };
export type Meeting = { id: number; title: string; started_at: number; ended_at: number | null; status: string; notes: string; summary: string | null; trashed_at: number | null; preview: string; event: string | null; summary_by?: string | null; folders?: number[] };
export type Line = { id: number; meeting_id: number; track: "me" | "them"; start_ms: number; end_ms: number; text: string; hidden: boolean };
export type Hit = { kind: "note" | "meeting" | "dictation"; id: string; title: string; snippet: string };
export type ActiveMeeting = { id: number; secs: number; paused: boolean; errors: string[] };
export const notesList = () => invoke<DbNote[]>("notes_list");
export const noteSave = (note: DbNote) => invoke<void>("note_save", { note });
/** Moves a note to the Trash for 30 days; saving it again (Undo) takes it back out. */
export const noteDelete = (id: string) => invoke<void>("note_delete", { id });
export const notesTrashed = () => invoke<TrashedNote[]>("notes_trashed");
export const noteRestore = (id: string) => invoke<void>("note_restore", { id });
export const noteDeleteForever = (id: string) => invoke<void>("note_delete_forever", { id });
export const search = (q: string) => invoke<Hit[]>("search", { q });
export const startMeeting = (title?: string, event?: CalEvent) => invoke<number>("start_meeting", { title, event });
export const activeMeeting = () => invoke<ActiveMeeting | null>("active_meeting");
export const pauseMeeting = (paused: boolean) => invoke<void>("pause_meeting", { paused });
export const finishMeeting = () => invoke<number>("finish_meeting");
export const meetings = (trashed = false) => invoke<Meeting[]>("meetings", { trashed });
export const meeting = (id: number) => invoke<{ meeting: Meeting; lines: Line[]; has_audio: boolean }>("meeting", { id });
export const renameMeeting = (id: number, title: string) => invoke<void>("rename_meeting", { id, title });
export const setMeetingNotes = (id: number, notes: string) => invoke<void>("set_meeting_notes", { id, notes });
export const trashMeeting = (id: number, trashed: boolean) => invoke<void>("trash_meeting", { id, trashed });
export const deleteMeeting = (id: number) => invoke<void>("delete_meeting", { id });
export const exportMeeting = (id: number, path: string) => invoke<void>("export_meeting", { id, path });
export const storageCounts = () => invoke<{ notes: number; meetings: number; audio_bytes: number }>("storage_counts");
export const deleteEverything = () => invoke<void>("delete_everything");

// ---------- Local AI notes (Phase 7) ----------
export type LlmState = { engine: boolean; model_id: string | null; ready: boolean; running: boolean; ram_gb: number; recommended: string };
export type Excerpt = { n: number; meeting_id: number; title: string; started_at: number; start_ms: number; text: string };
export type StreamEvent = { id: number; token: string | null; done: boolean; error: string | null };
export const llmState = () => invoke<LlmState>("llm_state");
export const summarize = (id: number) => invoke<string>("summarize", { id });
export const ask = (question: string) => invoke<string>("ask", { question });
export const stopAsk = () => invoke<void>("stop_ask");

// ---------- Your AI and AI apps (Phase 9) ----------
export type AiOption = { id: "own" | "claude" | "codex" | "lmstudio" | "ollama"; name: string; company: string | null; found: boolean; detail: string; models: string[] };
export type AiState = { choice: string | null; model: string | null; options: AiOption[] };
export type AppsState = { on: boolean; clients: string[]; command: string };
export const aiState = (rescan = false) => invoke<AiState>("ai_state", { rescan });
export const setAi = (id: string, model: string | null) => invoke<void>("set_ai", { id, model });
export const mcpState = () => invoke<AppsState>("mcp_state");
export const setAiApps = (on: boolean) => invoke<void>("set_ai_apps", { on });
/** The chosen AI, if any. */
export const currentAi = (s: AiState | null) => s?.options.find((o) => o.id === s.choice) ?? null;

// ---------- Calendar (Phase 8) ----------
export type Person = { name: string; email: string };
export type CalEvent = { id: string; title: string; start: number; end: number; calendar: string; color: string; attendees: Person[] };
export type CalendarState = { source?: "mac" | "link"; status: "authorized" | "denied" | "notDetermined" | "restricted" | "unavailable"; on: boolean; calendars: { id: string; title: string; color: string }[]; selected: string[]; updated: number };
export const calendarState = () => invoke<CalendarState>("calendar_state");
/** A call app started using the microphone (call detection): which app, and the calendar meeting it belongs to. */
export type CallPrompt = { key: string; app: string; title: string | null };
export const callState = () => invoke<{ supported: boolean }>("call_state");
export const accountName = () => invoke<string>("account_name");
export const calendarConnect = () => invoke<string>("calendar_connect");
/** Windows and Linux: a private iCal address. Bingsu checks it, keeps it in the keychain and never shows it again. */
export const calendarLink = (link: string) => invoke<string>("calendar_link", { link });
export const calendarDisconnect = () => invoke<void>("calendar_disconnect");
export const calendarSelect = (ids: string[]) => invoke<void>("calendar_select", { ids });
export const calendarEvents = (refresh = false) => invoke<{ events: CalEvent[]; updated: number }>("calendar_events", { refresh });

/** "Today", "Yesterday" or "Thu 19 Nov": how a day reads in every list. */
export function dayLabel(ms: number) {
  const d = new Date(ms), today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
}
export const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
/** "21:46 · 30 min": how a meeting's time reads everywhere (review #34). */
export const meetingMeta = (m: Meeting) =>
  [clockTime(m.started_at), m.status === "recording" ? "Recording" : m.ended_at ? `${Math.max(1, Math.round((m.ended_at - m.started_at) / 60_000))} min` : ""].filter(Boolean).join(" · ");
/** Meetings in runs of one day (review #33): by when they were recorded, or in Trash, deleted ("Deleted yesterday"). */
export function byDay<T = Meeting>(list: T[], at: (x: T) => number = (m) => (m as Meeting).started_at, prefix = "") {
  const groups: { label: string; items: T[] }[] = [];
  for (const m of list) {
    const day = dayLabel(at(m));
    const label = prefix ? `${prefix} ${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day}` : day;
    if (groups.at(-1)?.label === label) groups.at(-1)!.items.push(m);
    else groups.push({ label, items: [m] });
  }
  return groups;
}
export const clock = (ms: number) => { const s = Math.floor(ms / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };

export const onDownload = (cb: (p: Progress) => void) => listen<Progress>("download", (e) => cb(e.payload));

/** Errors arrive as plain strings from Rust; anything else becomes a readable message. */
export const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : String(e));

export const mb = (bytes: number) => (bytes >= 1e9 ? `${+(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
const names = new Intl.DisplayNames(["en"], { type: "language" });
export const langName = (code: string) => {
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
};
export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------- v1.8: Home, folders and Help (the Rust commands' contract) ----------
export type Activity = { at: number; words: number; secs: number; app: string | null; kind: string };
export type HomeStats = {
  events: Activity[];
  total: { words: number; secs: number; count: number };
  meetings: { count: number; total_ms: number; me_ms: number; them_ms: number; starts: number[] };
};
export const homeStats = (sinceMs: number) => invoke<HomeStats>("home_stats", { sinceMs });

export type Folder = { id: number; name: string; icon: string | null; color: string | null; position: number; count: number };
export const folders = () => invoke<Folder[]>("folders");
export const createFolder = (name: string, icon: string | null = null, color: string | null = null, meetingId: number | null = null) => invoke<Folder>("create_folder", { name, icon, color, meetingId });
export const renameFolder = (id: number, name: string) => invoke<Folder>("rename_folder", { id, name });
export const setFolderIcon = (id: number, icon: string | null, color: string | null) => invoke<Folder>("set_folder_icon", { id, icon, color });
export const moveFolder = (id: number, to: number) => invoke<Folder[]>("move_folder", { id, to });
export const deleteFolder = (id: number) => invoke<null>("delete_folder", { id });
export const fileMeeting = (meetingId: number, folderId: number, filed: boolean) => invoke<number[]>("file_meeting", { meetingId, folderId, filed });
export const meetingFolders = (meetingId: number) => invoke<number[]>("meeting_folders", { meetingId });
export const folderMeetings = (folderId: number, query: string | null = null) => invoke<Meeting[]>("folder_meetings", { folderId, query });

export type Permissions = { microphone: "allowed" | "denied" | "not-asked"; accessibility: boolean; calendar: "allowed" | "denied" | "not-asked" };
export const permissions = () => invoke<Permissions>("permissions");
export const bugReport = (includeLog: boolean) => invoke<string>("bug_report", { includeLog });
