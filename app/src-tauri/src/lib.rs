//! Bingsu's Rust core: app state and the commands the UI calls (PRD 10.5).
mod audio;
mod calendar;
mod calls;
mod desktop;
mod ics;
#[cfg(target_os = "macos")]
mod tap;
mod catalog;
pub mod db;
mod dictate;
mod llm;
pub mod mcp;
mod meeting;
mod downloads;
mod normalize;
mod stt;
mod tts;
mod vad;
mod voicecheck;
mod voicerec;

use catalog::Role;
use serde::Serialize;
use serde::de::DeserializeOwned;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_store::StoreExt;

/// Recordings stop on their own after this long (FR-11). The voice check gets longer.
const MAX_RECORDING_SECS: usize = 300; // 5 minutes; Silero VAD (P4.5) lifted v1's 30 s
const MAX_CHECK_SECS: usize = 45;
/// Notes are read aloud up to this many characters; streaming (P5.1) lifted v1's 500.
const MAX_SPEAK_CHARS: usize = 5000;
const NOTHING_HEARD: &str = "Didn't hear you. Check the mic in Settings → Dictation.";
/// macOS gives silent audio, not an error, when mic access is off (PRD 8.4).
const MIC_BLOCKED: &str = "Bingsu can't hear anything. On macOS, allow it in System Settings → Privacy & Security → Microphone, then restart Bingsu.";
const DEFAULT_SPEECH: &str = "moonshine-base-en";
const DEFAULT_VOICE: &str = "pocket-tts";

struct AppState {
    stt: RwLock<Option<stt::Stt>>,
    tts: RwLock<Option<tts::Tts>>,
    stt_id: Mutex<Option<String>>,
    tts_id: Mutex<Option<String>>,
    recording: Mutex<Option<audio::Recording>>,
    playback: Mutex<Option<audio::Playback>>,
    /// Serializes model loading so two calls never load the same model twice.
    loading: Mutex<()>,
    /// The faint-recording gate (FR-15), tuned by the voice check.
    gate: Mutex<f32>,
    /// The last voice-check recording, for the accuracy test (P2.6).
    last_check: Mutex<Option<(Vec<f32>, u32)>>,
    queue: Arc<downloads::Queue>,
    /// True while the hotkey is held (Phase 4).
    dictating: AtomicBool,
    /// Meetings and notes (Phase 6), opened at startup. AI apps read it too (P9.6).
    db: std::sync::OnceLock<Arc<db::Db>>,
    /// The answer Ask is streaming, so Stop can cancel it (P9.3).
    ask_run: Mutex<Option<Arc<llm::Run>>>,
    /// A note or a hotkey dictation being recorded (P10.1), and the app a dictation is going into.
    voice: Mutex<Option<(voicerec::VoiceRec, Option<String>)>>,
    meeting: Mutex<Option<ActiveMeeting>>,
    /// The notes model's server (Phase 7), created at startup.
    llm: std::sync::OnceLock<llm::Llm>,
    /// Yesterday's through next week's events, kept in memory only (Phase 8), and when they were read.
    events: Mutex<(Vec<calendar::Event>, i64)>,
    reminded: Mutex<std::collections::HashSet<String>>,
    /// Calls already offered (or reminded about) since they started, so each is asked about once.
    calls_asked: Mutex<std::collections::HashSet<String>>,
}

struct ActiveMeeting {
    id: i64,
    recorder: meeting::Recorder,
    /// When either side last had sound above the voice gate: a call is over only after a quiet minute.
    heard: Arc<Mutex<Instant>>,
}

impl AppState {
    fn new() -> Self {
        Self {
            stt: RwLock::new(None),
            tts: RwLock::new(None),
            stt_id: Mutex::new(None),
            tts_id: Mutex::new(None),
            recording: Mutex::new(None),
            playback: Mutex::new(None),
            loading: Mutex::new(()),
            gate: Mutex::new(audio::VOICE_RMS),
            last_check: Mutex::new(None),
            queue: downloads::Queue::new(),
            dictating: AtomicBool::new(false),
            db: std::sync::OnceLock::new(),
            meeting: Mutex::new(None),
            llm: std::sync::OnceLock::new(),
            ask_run: Mutex::new(None),
            voice: Mutex::new(None),
            events: Mutex::new((vec![], 0)),
            reminded: Mutex::new(Default::default()),
            calls_asked: Mutex::new(Default::default()),
        }
    }
    fn db(&self) -> Result<&db::Db, String> {
        self.db.get().map(|d| d.as_ref()).ok_or_else(|| "Storage isn't open yet.".to_string())
    }
    fn stop_playback(&self) {
        let playing = self.playback.lock().unwrap().take();
        if let Some(p) = playing {
            p.stop();
        }
    }
}

/// `BINGSU_MODELS_DIR`, or `<app local data>/models` (PRD 10.9).
fn models_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("BINGSU_MODELS_DIR") {
        return Ok(PathBuf::from(dir));
    }
    app.path().app_local_data_dir().map(|d| d.join("models")).map_err(|e| e.to_string())
}

#[cfg(test)]
pub(crate) fn models_dir_for_tests() -> PathBuf {
    std::env::var_os("BINGSU_MODELS_DIR").map(PathBuf::from).unwrap_or_else(|| {
        PathBuf::from(std::env::var_os("HOME").unwrap_or_default())
            .join("Library/Application Support/app.bingsu/models")
    })
}

// ---------- Settings (settings.json, shared with the UI's store plugin) ----------

fn setting<T: DeserializeOwned>(app: &AppHandle, key: &str) -> Option<T> {
    let store = app.store("settings.json").ok()?;
    serde_json::from_value(store.get(key)?).ok()
}

fn set_setting(app: &AppHandle, key: &str, value: impl Serialize) {
    if let Ok(store) = app.store("settings.json") {
        store.set(key, serde_json::json!(value));
        let _ = store.save();
    }
}

/// A model, note, dictation or recording id from the UI is one plain folder or file name: never
/// empty, `.`, `..`, a hidden name, an absolute path or anything with a separator (SECURITY.md S1).
pub(crate) fn plain_name(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\', '\0'])
}

fn installed(models: &std::path::Path, id: &str) -> bool {
    plain_name(id) && models.join(id).is_dir() && !models.join(format!("{id}.partial")).exists()
}

/// A path from the save dialog, checked again here because the UI could be lied to (SECURITY.md S2):
/// absolute, and ending in the one extension that command writes.
fn save_path(path: &str, ext: &str) -> Result<PathBuf, String> {
    let p = PathBuf::from(path);
    let ok = p.is_absolute() && p.file_stem().is_some() && p.extension().is_some_and(|e| e.eq_ignore_ascii_case(ext));
    if ok { Ok(p) } else { Err(format!("Bingsu only saves .{ext} files here.")) }
}

// ---------- Loading and switching models ----------

fn load_speech(app: &AppHandle, state: &AppState, id: &str) -> Result<(), String> {
    let dir = models_dir(app)?.join(id);
    let (family, name) = match catalog::find(id) {
        Some(e) => (stt::Family::from_name(&e.family), e.name.clone()),
        None => (stt::Family::detect(&dir), id.to_string()),
    };
    let family = family.ok_or_else(|| format!("Bingsu doesn't know how to run {name} yet."))?;
    let t = Instant::now();
    let language = stt::pinned_language(family, &setting::<Vec<String>>(app, "languages").unwrap_or_default());
    let loaded = stt::Stt::load(&dir, family, &name, language.as_deref()).inspect_err(|e| log::error!("{e}"))?;
    log::info!("loaded {name} in {} ms", t.elapsed().as_millis());
    *state.stt.write().unwrap() = Some(loaded);
    *state.stt_id.lock().unwrap() = Some(id.to_string());
    Ok(())
}

fn load_voice(app: &AppHandle, state: &AppState, id: &str) -> Result<(), String> {
    let dir = models_dir(app)?.join(id);
    let entry = catalog::find(id).ok_or_else(|| format!("{id} isn't in the catalog."))?;
    let family = tts::Family::from_name(&entry.family).ok_or_else(|| format!("Bingsu can't run {} yet.", entry.name))?;
    let t = Instant::now();
    let loaded = tts::Tts::load(&dir, family, &entry.name, &entry.voices).inspect_err(|e| log::error!("{e}"))?;
    log::info!("loaded {} in {} ms", entry.name, t.elapsed().as_millis());
    *state.tts.write().unwrap() = Some(loaded);
    *state.tts_id.lock().unwrap() = Some(id.to_string());
    Ok(())
}

#[derive(Serialize)]
struct Loaded {
    /// True when no speech model is installed yet: show the first run.
    needs_setup: bool,
    stt_id: Option<String>,
    stt_model: Option<String>,
    tts_id: Option<String>,
    tts_model: Option<String>,
    voices: Vec<String>,
    has_speed: bool,
    load_ms: u64,
}

fn loaded(state: &AppState, started: Instant, needs_setup: bool) -> Loaded {
    let stt = state.stt.read().unwrap();
    let tts = state.tts.read().unwrap();
    Loaded {
        needs_setup,
        stt_id: state.stt_id.lock().unwrap().clone(),
        stt_model: stt.as_ref().map(|s| s.name.clone()),
        tts_id: state.tts_id.lock().unwrap().clone(),
        tts_model: tts.as_ref().map(|t| t.name.clone()),
        voices: tts.as_ref().map(|t| t.voice_names()).unwrap_or_default(),
        has_speed: tts.as_ref().is_some_and(|t| t.family.has_speed()),
        load_ms: started.elapsed().as_millis() as u64,
    }
}

#[tauri::command]
async fn load_models(app: AppHandle, state: State<'_, AppState>) -> Result<Loaded, String> {
    let started = Instant::now();
    let models = models_dir(&app)?;
    let _guard = state.loading.lock().unwrap();
    if let Some(p) = setting::<voicecheck::Profile>(&app, "profile") {
        *state.gate.lock().unwrap() = p.gate_rms;
    }
    let speech: String = setting(&app, "speech_model").unwrap_or_else(|| DEFAULT_SPEECH.into());
    if !installed(&models, &speech) {
        return Ok(loaded(&state, started, true));
    }
    if state.stt_id.lock().unwrap().as_deref() != Some(&speech) {
        load_speech(&app, &state, &speech)?;
    }
    let voice: String = setting(&app, "voice_model").unwrap_or_else(|| DEFAULT_VOICE.into());
    if installed(&models, &voice) && state.tts_id.lock().unwrap().as_deref() != Some(&voice) {
        load_voice(&app, &state, &voice)?;
    }
    Ok(loaded(&state, started, false))
}

/// Switches the speech or voice model, loading it off the UI thread (P2.3).
#[tauri::command]
async fn use_model(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<Loaded, String> {
    let started = Instant::now();
    let models = models_dir(&app)?;
    if !plain_name(&id) {
        return Err("Not a model.".into());
    }
    let Some(entry) = catalog::find(&id) else {
        // A folder you added yourself (P5.9): speech models only, detected from file names.
        stt::Family::detect(&models.join(&id)).ok_or_else(|| format!("Bingsu can't tell what kind of model {id} is."))?;
        let _guard = state.loading.lock().unwrap();
        load_speech(&app, &state, &id)?;
        set_setting(&app, "speech_model", &id);
        return Ok(loaded(&state, started, false));
    };
    if !installed(&models, &id) {
        return Err(format!("{} isn't downloaded yet.", entry.name));
    }
    let _guard = state.loading.lock().unwrap();
    match entry.role {
        Role::Speech => {
            load_speech(&app, &state, &id)?;
            set_setting(&app, "speech_model", &id);
        }
        Role::Voice => {
            state.stop_playback();
            load_voice(&app, &state, &id)?;
            set_setting(&app, "voice_model", &id);
        }
        // The notes model loads on first use, in its own process (Phase 7).
        Role::Llm => {
            if let Some(why) = llm::too_big(entry.min_ram_gb, ram_gb()) {
                return Err(format!("{} {why}. {} fits it.", entry.name, catalog::find(llm::recommend(ram_gb())).map_or("A smaller model", |e| e.name.as_str())));
            }
            set_setting(&app, "llm_model", &id)
        }
        Role::Engine => return Err("The engine runs by itself; pick a notes model instead.".into()),
    }
    Ok(loaded(&state, started, false))
}

// ---------- Catalog and downloads (P2.1, P2.2) ----------

#[derive(Serialize)]
struct Installed {
    id: String,
    bytes_on_disk: u64,
    verified: bool,
    /// The catalog lists a different build than the one on disk (P5.10).
    outdated: bool,
}

/// A speech model folder you dropped into the models folder yourself (P5.9).
#[derive(Serialize)]
struct OwnModel {
    id: String,
    family: String,
    bytes_on_disk: u64,
}

fn own_models(models: &std::path::Path) -> Vec<OwnModel> {
    std::fs::read_dir(models)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter(|e| e.path().is_dir())
                .filter_map(|e| {
                    let id = e.file_name().to_string_lossy().into_owned();
                    if id.starts_with('.') || catalog::find(&id).is_some() {
                        return None;
                    }
                    let family = stt::Family::detect(&e.path())?;
                    Some(OwnModel { id, family: format!("{family:?}"), bytes_on_disk: downloads::dir_size(&e.path()) })
                })
                .collect()
        })
        .unwrap_or_default()
}

#[derive(Serialize)]
struct ModelsState {
    catalog: &'static catalog::Catalog,
    installed: Vec<Installed>,
    own: Vec<OwnModel>,
    downloads: Vec<downloads::Progress>,
    models_dir: String,
    free_bytes: Option<u64>,
}

#[tauri::command]
async fn models_state(app: AppHandle, state: State<'_, AppState>) -> Result<ModelsState, String> {
    let models = models_dir(&app)?;
    let installed = catalog::catalog()
        .models
        .iter()
        .filter(|m| installed(&models, &m.id))
        .map(|m| {
            let ok = std::fs::read_to_string(models.join(format!("{}.ok", m.id))).ok();
            Installed {
                id: m.id.clone(),
                bytes_on_disk: downloads::dir_size(&models.join(&m.id)),
                verified: ok.is_some(),
                outdated: matches!((&ok, &m.sha256), (Some(have), Some(want)) if !have.trim().eq_ignore_ascii_case(want)),
            }
        })
        .collect();
    let _ = std::fs::create_dir_all(&models);
    Ok(ModelsState {
        catalog: catalog::catalog(),
        installed,
        own: own_models(&models),
        downloads: state.queue.statuses(),
        models_dir: models.display().to_string(),
        free_bytes: fs4::available_space(&models).ok(),
    })
}

#[tauri::command]
async fn download_model(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    let entry = catalog::find(&id).ok_or_else(|| format!("{id} isn't in the catalog."))?;
    // Not gigabytes for a notes model this Mac can't run (Yogurt #57).
    if entry.role == Role::Llm && let Some(why) = llm::too_big(entry.min_ram_gb, ram_gb()) {
        return Err(format!("{} {why}.", entry.name));
    }
    let done = std::fs::metadata(models_dir(&app)?.join(format!("{id}.partial"))).map(|m| m.len()).unwrap_or(0);
    state.queue.enqueue(&id, entry.bytes, done);
    let _ = app.emit("download", downloads::Progress { id, state: "queued", done, total: entry.bytes, error: None });
    Ok(())
}

#[tauri::command]
async fn pause_download(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if let Some(p) = state.queue.pause(&id) {
        let _ = app.emit("download", p);
    }
    Ok(())
}

#[tauri::command]
async fn cancel_download(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if let Some(p) = state.queue.cancel(&id) {
        let _ = std::fs::remove_file(models_dir(&app)?.join(format!("{id}.partial")));
        let _ = app.emit("download", p);
    }
    Ok(())
}

#[tauri::command]
async fn delete_model(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if state.stt_id.lock().unwrap().as_deref() == Some(&id) || state.tts_id.lock().unwrap().as_deref() == Some(&id) {
        return Err("This model is in use. Switch to another one first.".into());
    }
    state.queue.cancel(&id);
    downloads::delete(&models_dir(&app)?, &id)?;
    log::info!("deleted {id}");
    Ok(())
}

/// Downloads the catalog's newer build of a model; the old copy stays until the new one verifies (P5.10).
#[tauri::command]
async fn update_model(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    let entry = catalog::find(&id).ok_or_else(|| format!("{id} isn't in the catalog."))?;
    let _ = std::fs::remove_file(models_dir(&app)?.join(format!("{id}.ok")));
    state.queue.enqueue(&id, entry.bytes, 0);
    Ok(())
}

/// P5.5: everything useful for a bug report, and nothing you said or typed.
#[tauri::command]
async fn diagnostics(app: AppHandle, state: State<'_, AppState>) -> Result<String, String> {
    let accuracy: HashMap<String, Accuracy> = setting(&app, "accuracy").unwrap_or_default();
    let speeds: Vec<String> = accuracy.values().map(|a| format!("{} RTF {:.3} ({})", a.id, a.rtf, a.hardware)).collect();
    let log = log_text(&app)?;
    let tail = last_lines(&log, 200);
    Ok(format!(
        "Bingsu {}\nOS: {} {} · {}\nSpeech model: {}\nVoice model: {}\nAccessibility: {}\nSpeed checks: {}\n\nLast {} log lines:\n{}",
        app.package_info().version,
        std::env::consts::OS,
        std::env::consts::ARCH,
        hardware(),
        state.stt_id.lock().unwrap().clone().unwrap_or_else(|| "none".into()),
        state.tts_id.lock().unwrap().clone().unwrap_or_else(|| "none".into()),
        if dictate::accessibility_trusted() { "allowed" } else { "not allowed" },
        if speeds.is_empty() { "none yet".into() } else { speeds.join("; ") },
        tail.len(),
        tail.join("\n")
    ))
}

/// Bingsu's log file. It holds no content: no transcripts, notes or dictations (P5.5).
fn log_text(app: &AppHandle) -> Result<String, String> {
    Ok(std::fs::read_to_string(app.path().app_log_dir().map_err(|e| e.to_string())?.join("Bingsu.log")).unwrap_or_default())
}

fn last_lines(text: &str, n: usize) -> Vec<&str> {
    let mut tail: Vec<&str> = text.lines().rev().take(n).collect();
    tail.reverse();
    tail
}

// ---------- Help (v1.8) ----------

#[derive(Serialize, Debug)]
struct Permissions {
    /// allowed, denied or not-asked
    microphone: String,
    accessibility: bool,
    calendar: String,
}

/// macOS's status words as Help says them.
fn allowed(status: &str) -> String {
    match status {
        "authorized" => "allowed",
        "notDetermined" | "unavailable" => "not-asked",
        _ => "denied",
    }
    .into()
}

/// Reads each permission without ever asking for it: no prompt can appear.
fn permissions_now(calendar: &str) -> Permissions {
    Permissions {
        microphone: allowed(mic_authorization()),
        accessibility: dictate::accessibility_trusted(),
        calendar: allowed(calendar),
    }
}

#[tauri::command]
async fn permissions(app: AppHandle) -> Permissions {
    permissions_now(&calendar_status(&app))
}

/// "Allowed: microphone, calendar · Not allowed: accessibility"
fn permissions_line(p: &Permissions) -> String {
    let all = [("microphone", p.microphone.as_str()), ("accessibility", if p.accessibility { "allowed" } else { "denied" }), ("calendar", p.calendar.as_str())];
    [("Allowed", "allowed"), ("Not allowed", "denied"), ("Not asked", "not-asked")]
        .iter()
        .filter_map(|(label, status)| {
            let names: Vec<&str> = all.iter().filter(|(_, s)| s == status).map(|(n, _)| *n).collect();
            (!names.is_empty()).then(|| format!("{label}: {}", names.join(", ")))
        })
        .collect::<Vec<_>>()
        .join(" · ")
}

/// The report's text: `head` (versions, models, permissions), counts, and the log's last 40 lines if
/// asked. Never a title, transcript, note or folder name; the home folder is shown as ~.
fn bug_report_text(head: &str, db: &db::Db, log: &str, include_log: bool, home: &str) -> Result<String, String> {
    let n = |k: i64, what: &str| format!("{k} {what}{}", if k == 1 { "" } else { "s" });
    let (notes, meetings) = db.counts()?;
    let mut out = format!("{head}\n{} · {} · {}", n(db.folders()?.len() as i64, "folder"), n(meetings, "meeting"), n(notes, "note"));
    if include_log {
        let tail = last_lines(log, 40);
        out += &format!("\nRecent log, no transcripts ({} lines):\n{}", tail.len(), tail.join("\n"));
    }
    let home = home.trim_end_matches('/');
    Ok(if home.is_empty() { out } else { out.replace(home, "~") })
}

/// Report a Bug: plain text for a GitHub issue, built from what diagnostics uses.
#[tauri::command]
async fn bug_report(app: AppHandle, state: State<'_, AppState>, include_log: bool) -> Result<String, String> {
    let speech = state.stt.read().unwrap().as_ref().map(|s| s.name.clone()).or_else(|| state.stt_id.lock().unwrap().clone()).unwrap_or_else(|| "none".into());
    let voice = state.tts.read().unwrap().as_ref().map(|t| t.name.clone()).or_else(|| state.tts_id.lock().unwrap().clone()).unwrap_or_else(|| "none".into());
    let ai = ai_choice(&app).map_or_else(
        || "none".into(),
        |id| {
            let version = matches!(id.as_str(), "claude" | "codex").then(|| llm::cli(&id, false)).flatten().map(|(_, v)| format!(" {v}")).unwrap_or_default();
            format!("{}{version}", ai_name(&id))
        },
    );
    let head = format!(
        "Bingsu {} · macOS {} ({})\nSpeech: {speech} · Voice: {voice} · AI: {ai}\n{}",
        app.package_info().version,
        sysinfo::System::os_version().unwrap_or_else(|| "unknown".into()),
        if cfg!(target_arch = "aarch64") { "Apple silicon" } else { "Intel" },
        permissions_line(&permissions_now(&calendar_status(&app))),
    );
    let home = app.path().home_dir().map(|h| h.display().to_string()).unwrap_or_default();
    bug_report_text(&head, state.db()?, &log_text(&app)?, include_log, &home)
}

#[derive(Serialize)]
struct Host {
    host: String,
    why: String,
}

/// FR-39: every host Bingsu can reach, from the same list the download code checks, plus your
/// calendar link's host once you've pasted one (its host only: the address itself is a secret).
#[tauri::command]
fn network_hosts(app: AppHandle) -> Vec<Host> {
    let mut hosts: Vec<Host> = downloads::ALLOWED_HOSTS.iter().map(|(host, why)| Host { host: host.to_string(), why: why.to_string() }).collect();
    if let Some(host) = setting::<String>(&app, "calendar_host").filter(|h| !h.is_empty() && calendar_on(&app)) {
        hosts.push(Host { host, why: "Your calendar link, read when Bingsu opens and when you look at Meetings".into() });
    }
    hosts
}

// ---------- Recording, the voice check and the accuracy test ----------

#[tauri::command]
async fn start_recording(app: AppHandle, state: State<'_, AppState>, on_level: Channel<f32>, check: Option<bool>) -> Result<(), String> {
    if state.dictating.load(Ordering::SeqCst) {
        return Err("Bingsu is already listening for dictation.".into());
    }
    state.stop_playback(); // FR-23: Record stops the current clip first
    let mut slot = state.recording.lock().unwrap();
    if slot.is_some() {
        return Err("Already recording.".into());
    }
    let max = if check == Some(true) { MAX_CHECK_SECS } else { MAX_RECORDING_SECS };
    let device: Option<String> = setting(&app, "input_device");
    let recording = audio::start(max, device, move |level| {
        let _ = on_level.send(level);
    })
    .inspect_err(|e| log::warn!("start_recording: {e}"))?;
    *slot = Some(recording);
    Ok(())
}

fn finish_recording(state: &AppState) -> Result<(Vec<f32>, u32, f32), String> {
    let recording = state.recording.lock().unwrap().take().ok_or("Not recording.")?;
    let (samples, rate) = recording.finish()?;
    let audio_secs = samples.len() as f32 / rate.max(1) as f32;
    if audio_secs > 0.5 && samples.iter().all(|s| *s == 0.0) {
        log::warn!("{audio_secs:.1} s of exact zeros: mic access is probably off");
        return Err(MIC_BLOCKED.into());
    }
    Ok((samples, rate, audio_secs))
}

#[derive(Serialize)]
struct CheckResult {
    profile: voicecheck::Profile,
    advice: Option<&'static str>,
    sentences: [&'static str; 3],
}

#[tauri::command]
fn check_sentences() -> [&'static str; 3] {
    voicecheck::SENTENCES
}

/// Ends the voice check, measures it, and tunes the faint gate (P2.5).
#[tauri::command]
async fn stop_voice_check(app: AppHandle, state: State<'_, AppState>) -> Result<CheckResult, String> {
    let (samples, rate, secs) = finish_recording(&state)?;
    if secs < voicecheck::QUIET_SECS + 3.0 {
        return Err("That was too short. Stay quiet for 2 seconds, then read all three sentences.".into());
    }
    let profile = voicecheck::analyze(&samples, rate);
    log::info!("voice check: {profile:?}");
    *state.gate.lock().unwrap() = profile.gate_rms;
    *state.last_check.lock().unwrap() = Some((samples, rate));
    set_setting(&app, "profile", &profile);
    Ok(CheckResult { advice: voicecheck::advice(&profile), profile, sentences: voicecheck::SENTENCES })
}

#[derive(Serialize, serde::Deserialize, Clone)]
struct Accuracy {
    id: String,
    errors: usize,
    words: usize,
    rtf: f32,
    heard: String,
    hardware: String,
}

fn hardware() -> String {
    let mut sys = sysinfo::System::new();
    sys.refresh_cpu_all();
    let cpu = sys.cpus().first().map(|c| c.brand().trim().to_string()).unwrap_or_default();
    format!("{} · {cpu} · {} cores", std::env::consts::OS, sys.cpus().len())
}

/// Runs the last voice-check recording through each downloaded speech model (P2.6).
#[tauri::command]
async fn test_models(app: AppHandle, state: State<'_, AppState>, ids: Vec<String>) -> Result<Vec<Accuracy>, String> {
    let (samples, rate) = state.last_check.lock().unwrap().clone().ok_or("Run the voice check first.")?;
    let speech = &samples[((voicecheck::QUIET_SECS * rate as f32) as usize).min(samples.len())..];
    let reference = voicecheck::SENTENCES.join(" ");
    let models = models_dir(&app)?;
    let hw = hardware();
    let active = state.stt_id.lock().unwrap().clone();
    let mut results = vec![];
    for id in ids.iter().filter(|id| installed(&models, id)) {
        let entry = match catalog::find(id) {
            Some(e) if e.role == Role::Speech => e,
            _ => continue,
        };
        let started = Instant::now();
        let heard = if active.as_deref() == Some(id.as_str()) {
            state.stt.read().unwrap().as_ref().map(|s| s.transcribe(speech, rate)).unwrap_or_default()
        } else {
            let family = stt::Family::from_name(&entry.family).ok_or("unknown family")?;
            stt::Stt::load(&models.join(id), family, &entry.name, None)?.transcribe(speech, rate)
        };
        let secs = started.elapsed().as_secs_f32();
        let (errors, words) = voicecheck::word_errors(&reference, &heard);
        let rtf = secs / (speech.len() as f32 / rate as f32).max(0.1);
        log::info!("accuracy {id}: {errors}/{words} errors, rtf {rtf:.3}");
        results.push(Accuracy { id: id.clone(), errors, words, rtf, heard, hardware: hw.clone() });
    }
    let mut cache: HashMap<String, Accuracy> = setting(&app, "accuracy").unwrap_or_default();
    for r in &results {
        cache.insert(r.id.clone(), r.clone());
    }
    set_setting(&app, "accuracy", &cache);
    Ok(results)
}

// ---------- Read aloud ----------

#[derive(Serialize)]
struct Spoken {
    audio_secs: f32,
    process_ms: u64,
    model: String,
    voice: String,
}

const NO_VOICE: &str = "No voice model yet. Pick one in Settings → Models.";

/// Trims, checks the length and turns numbers, money and links into words (P5.2).
fn speakable(text: &str) -> Result<Vec<String>, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("This note is empty.".into());
    }
    if text.chars().count() > MAX_SPEAK_CHARS {
        return Err(format!("Notes can be up to {MAX_SPEAK_CHARS} characters."));
    }
    // "https://" alone normalizes to nothing; `speak` reads parts[0] (SECURITY.md S4).
    let parts = normalize::sentences(&normalize::normalize(text));
    if parts.is_empty() {
        return Err("There are no words to read in this note.".into());
    }
    Ok(parts)
}

#[derive(Serialize, Clone)]
struct SpeechEvent {
    /// playing or ended
    state: &'static str,
    played_secs: f32,
    /// Known once every sentence has been generated.
    total_secs: Option<f32>,
}

/// Reads text aloud, streaming sentence by sentence (P5.1): the first sentence plays while the rest
/// is generated. Progress arrives as `speech` events.
#[tauri::command]
async fn speak(app: AppHandle, state: State<'_, AppState>, text: String, voice: String, speed: Option<f32>) -> Result<Spoken, String> {
    let speed = speed.unwrap_or(1.0);
    let parts = speakable(&text)?;
    state.stop_playback(); // FR-23: never two clips at once
    let started = Instant::now();
    let (first, rate, model) = {
        let guard = state.tts.read().unwrap();
        let tts = guard.as_ref().ok_or(NO_VOICE)?;
        let (samples, rate) = tts.synthesize(&parts[0], &voice, speed)?;
        (samples, rate, tts.name.clone())
    };
    let first_ms = started.elapsed().as_millis() as u64;
    let first_secs = first.len() as f32 / rate.max(1) as f32;
    let total_ms = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let (emitter, total) = (app.clone(), total_ms.clone());
    let (playback, chunks) = audio::play_stream(rate, move |played, ended| {
        let t = total.load(Ordering::Relaxed);
        let _ = emitter.emit("speech", SpeechEvent { state: if ended { "ended" } else { "playing" }, played_secs: played, total_secs: (t > 0).then(|| t as f32 / 1000.0) });
    })?;
    let _ = chunks.send(first);
    let stop = playback.stop_flag();
    *state.playback.lock().unwrap() = Some(playback);
    let (app2, voice2, rest) = (app.clone(), voice.clone(), parts[1..].to_vec());
    std::thread::spawn(move || {
        let state = app2.state::<AppState>();
        let mut secs = first_secs;
        for part in rest {
            if stop.load(Ordering::Relaxed) {
                return;
            }
            let next = state.tts.read().unwrap().as_ref().map(|t| t.synthesize(&part, &voice2, speed));
            match next {
                Some(Ok((samples, _))) => {
                    secs += samples.len() as f32 / rate.max(1) as f32;
                    if chunks.send(samples).is_err() {
                        return;
                    }
                }
                _ => break,
            }
        }
        total_ms.store((secs * 1000.0) as u32, Ordering::Relaxed);
    });
    log::info!("read aloud: first sound after {first_ms} ms, {} sentence(s)", parts.len());
    Ok(Spoken { audio_secs: first_secs, process_ms: first_ms, model, voice })
}

#[tauri::command]
async fn stop_speaking(state: State<'_, AppState>) -> Result<(), String> {
    state.stop_playback();
    Ok(())
}

#[tauri::command]
async fn save_speech(state: State<'_, AppState>, text: String, voice: String, speed: Option<f32>, path: String) -> Result<Spoken, String> {
    save_path(&path, "wav")?;
    let parts = speakable(&text)?;
    let guard = state.tts.read().unwrap();
    let tts = guard.as_ref().ok_or(NO_VOICE)?;
    let started = Instant::now();
    let (mut all, mut rate) = (vec![], 24_000);
    for part in &parts {
        let (samples, r) = tts.synthesize(part, &voice, speed.unwrap_or(1.0))?;
        rate = r;
        all.extend(samples);
    }
    if !sherpa_onnx::write(&path, &all, rate as i32) {
        return Err(format!("Couldn't write {path}."));
    }
    Ok(Spoken {
        audio_secs: all.len() as f32 / rate.max(1) as f32,
        process_ms: started.elapsed().as_millis() as u64,
        model: tts.name.clone(),
        voice,
    })
}

#[derive(Serialize)]
struct Devices {
    /// The mic in use: your pick if it's connected, else the system default.
    input: Option<String>,
    output: Option<String>,
    inputs: Vec<String>,
    default_input: Option<String>,
}

#[tauri::command]
async fn devices(app: AppHandle) -> Devices {
    let inputs = audio::input_names();
    let default_input = audio::input_name();
    let chosen: Option<String> = setting(&app, "input_device");
    let input = chosen.filter(|c| inputs.contains(c)).or_else(|| default_input.clone());
    let d = Devices { input, output: audio::output_name(), inputs, default_input };
    log::info!("devices: in {:?}, out {:?}", d.input, d.output);
    d
}

// ---------- Long recordings: notes and dictation (P10.1) ----------

/// The speech model as a function from 16 kHz samples to text, with your words applied.
pub(crate) fn transcriber(app: &AppHandle) -> meeting::Transcribe {
    let app = app.clone();
    Arc::new(move |samples: &[f32]| {
        let state = app.state::<AppState>();
        let text = state.stt.read().unwrap().as_ref().map(|s| s.transcribe(samples, meeting::RATE)).unwrap_or_default();
        let words: Vec<String> = setting(&app, "words").unwrap_or_default();
        dictate::respell(&text, &words)
    })
}

pub(crate) fn voice_options(app: &AppHandle, on_text: Arc<dyn Fn(&str) + Send + Sync>, on_level: Arc<dyn Fn(f32) + Send + Sync>) -> voicerec::Options {
    let state = app.state::<AppState>();
    let profile: Option<voicecheck::Profile> = setting(app, "profile");
    voicerec::Options {
        vad: vad_model(app),
        gate: *state.gate.lock().unwrap(),
        pause_secs: profile.map_or(0.8, |p| p.pause_secs),
        source: meeting::Source::Mic(setting(app, "input_device")),
        transcribe: transcriber(app),
        on_text,
        on_level,
    }
}

/// Whisper's stock phrases on faint audio count as nothing heard; returns the model's name.
pub(crate) fn check_heard(state: &AppState, text: &str, audio_secs: f32) -> Result<String, String> {
    let guard = state.stt.read().unwrap();
    let stt = guard.as_ref().ok_or("The speech model is still loading.")?;
    if stt.family == stt::Family::Whisper && stt::whisper_stock_phrase(text, (audio_secs * 1000.0) as u32) {
        return Err(NOTHING_HEARD.into());
    }
    Ok(stt.name.clone())
}

fn notes_audio_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("notes"))
}

#[derive(Serialize, Clone)]
struct NoteText {
    id: String,
    text: String,
}

/// Record starts a note with no length limit; its words arrive as `note-text` events at each pause.
#[tauri::command]
async fn start_note(app: AppHandle, state: State<'_, AppState>, on_level: Channel<f32>) -> Result<String, String> {
    if state.dictating.load(Ordering::SeqCst) || state.voice.lock().unwrap().is_some() {
        return Err("Bingsu is already listening.".into());
    }
    if state.stt.read().unwrap().is_none() {
        return Err("The speech model is still loading.".into());
    }
    state.stop_playback(); // FR-23: Record stops the current clip first
    let id = format!("{:x}", now_ms());
    let dir = notes_audio_dir(&app)?.join(&id);
    let (emitter, note_id) = (app.clone(), id.clone());
    let on_text: Arc<dyn Fn(&str) + Send + Sync> = Arc::new(move |t: &str| {
        let _ = emitter.emit("note-text", NoteText { id: note_id.clone(), text: t.to_string() });
    });
    let on_level: Arc<dyn Fn(f32) + Send + Sync> = Arc::new(move |l| {
        let _ = on_level.send(l);
    });
    let rec = voicerec::start(id.clone(), dir, voice_options(&app, on_text, on_level)).inspect_err(|e| log::warn!("start_note: {e}"))?;
    // Stop and keep what's there if the disk fills up (P10.1).
    let low = rec.low_disk.clone();
    let watcher = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let busy = watcher.state::<AppState>().voice.lock().unwrap().is_some();
        if !busy {
            break;
        }
        if low.load(Ordering::Relaxed) {
            let _ = watcher.emit("recording-low-disk", voicerec::LOW_DISK);
            break;
        }
    });
    *state.voice.lock().unwrap() = Some((rec, None));
    dictate::tray_mood("listening");
    log::info!("note {id}: recording");
    Ok(id)
}

#[derive(Serialize)]
struct NoteDone {
    id: String,
    text: String,
    audio_secs: f32,
    process_ms: u64,
    model: String,
}

/// Stop: transcribes the last phrase (about a second) and returns the whole note. The audio stays in
/// `<data>/notes/<id>/note.wav` (P10.2).
#[tauri::command]
async fn stop_note(app: AppHandle, state: State<'_, AppState>) -> Result<NoteDone, String> {
    let (rec, _) = state.voice.lock().unwrap().take().ok_or("Not recording.")?;
    let dir = rec.dir.clone();
    dictate::tray_mood("thinking");
    let done = rec.finish().and_then(|d| check_heard(&state, &d.text, d.audio_secs).map(|model| (d, model)));
    dictate::tray_mood(if done.is_ok() { "giggle" } else { "idle" });
    let (done, model) = done.inspect_err(|_| {
        let _ = std::fs::remove_dir_all(&dir);
    })?;
    if setting::<i64>(&app, "keep_note_audio") == Some(0) {
        let _ = std::fs::remove_dir_all(&dir);
    }
    log::info!("note {}: {:.1} s, finished in {} ms", done.id, done.audio_secs, done.process_ms);
    // Home's tally: a dictated note counts once, here, when it finishes (never on a save or an edit).
    if let Ok(db) = state.db()
        && db.add_activity(now_ms(), "note", None, &done.text, done.audio_secs.into()).is_ok()
    {
        let _ = app.emit("activity-changed", ());
    }
    Ok(NoteDone { id: done.id, text: done.text, audio_secs: done.audio_secs, process_ms: done.process_ms, model })
}

/// How long meeting audio is kept, in days: -1 forever, 0 not at all. Honours Phase 6's old switch.
fn keep_meeting_audio(app: &AppHandle) -> i64 {
    setting(app, "keep_meeting_audio").unwrap_or(if setting::<bool>(app, "keep_audio") == Some(false) { 0 } else { -1 })
}

/// Deletes audio past its keep date (D28). Meetings and notes keep their text; History entries go whole.
fn sweep(app: &AppHandle) {
    let (Ok(data), state) = (data_dir(app), app.state::<AppState>()) else { return };
    let Ok(db) = state.db() else { return };
    let keep = Keep { dictations: setting(app, "keep_dictations").unwrap_or(30), notes: setting(app, "keep_note_audio").unwrap_or(-1), meetings: keep_meeting_audio(app) };
    sweep_in(&data, db, keep, now_ms());
}

/// How many days each kind of audio is kept: -1 forever, 0 not at all.
struct Keep {
    dictations: i64,
    notes: i64,
    meetings: i64,
}

fn sweep_in(data: &std::path::Path, db: &db::Db, keep: Keep, now: i64) {
    let day = 86_400_000i64;
    if keep.dictations > 0 {
        for id in db.dictations_before(now - keep.dictations * day).unwrap_or_default() {
            let _ = db.delete_dictation(&id);
            let _ = std::fs::remove_dir_all(data.join("dictations").join(&id));
        }
    }
    if keep.notes > 0
        && let Ok(dirs) = std::fs::read_dir(data.join("notes"))
    {
        let changed_ms = |d: &std::fs::DirEntry| d.metadata().and_then(|m| m.modified()).ok()?.duration_since(std::time::UNIX_EPOCH).ok().map(|t| t.as_millis() as i64);
        for d in dirs.flatten().filter(|d| !d.file_name().to_string_lossy().starts_with('.')) {
            if changed_ms(&d).is_some_and(|t| t < now - keep.notes * day) {
                let _ = std::fs::remove_dir_all(d.path());
            }
        }
    }
    if keep.meetings > 0 {
        for m in db.meetings(false).unwrap_or_default().iter().filter(|m| m.started_at < now - keep.meetings * day) {
            let dir = data.join("meetings").join(m.id.to_string());
            let _ = std::fs::remove_file(dir.join("me.wav"));
            let _ = std::fs::remove_file(dir.join("them.wav"));
        }
    }
}

#[cfg(test)]
mod sweep_tests {
    use super::*;

    /// D28: audio past its keep date goes; transcripts, notes and recent History stay.
    #[test]
    fn sweep_deletes_old_audio_and_keeps_the_text() {
        let data = std::env::temp_dir().join(format!("bingsu-sweep-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&data);
        let touch = |p: PathBuf| {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, b"RIFF").unwrap();
            p
        };
        let db = db::Db::open(&data.join("bingsu.db")).unwrap();
        let day = 86_400_000i64;
        let now = now_ms() + 40 * day; // everything made "today" is 40 days old by then
        let dictation = |id: &str, created_at| db::Dictation { id: id.into(), text: format!("{id} text"), app: None, created_at, audio_secs: 1.0, has_audio: true };
        db.add_dictation(&dictation("old", now_ms())).unwrap();
        db.add_dictation(&dictation("new", now - day)).unwrap();
        let old_wav = touch(data.join("dictations/old/note.wav"));
        let new_wav = touch(data.join("dictations/new/note.wav"));
        let meeting = db.create_meeting("Design review").unwrap();
        db.add_line(meeting, "me", 0, 900, "Let's ship on Friday.").unwrap();
        let me = touch(data.join(format!("meetings/{meeting}/me.wav")));
        let old_note = touch(data.join("notes/a1/note.wav"));
        let new_note = touch(data.join("notes/b2/note.wav"));
        let soon = std::time::UNIX_EPOCH + std::time::Duration::from_millis((now - day) as u64);
        let mut folder = std::fs::OpenOptions::new();
        folder.read(true);
        #[cfg(windows)] // Windows opens a folder only with FILE_FLAG_BACKUP_SEMANTICS, and its time needs FILE_WRITE_ATTRIBUTES
        std::os::windows::fs::OpenOptionsExt::access_mode(std::os::windows::fs::OpenOptionsExt::custom_flags(&mut folder, 0x0200_0000), 0x100);
        folder.open(data.join("notes/b2")).unwrap().set_modified(soon).unwrap();

        sweep_in(&data, &db, Keep { dictations: 30, notes: 30, meetings: 30 }, now);

        let left: Vec<String> = db.dictations().unwrap().into_iter().map(|d| d.id).collect();
        assert_eq!(left, ["new"], "History entries past 30 days go whole");
        assert_eq!(db.home_stats(0).unwrap().total.count, 2, "Home's tally keeps both");
        assert!(!old_wav.exists() && new_wav.exists());
        assert!(!me.exists(), "old meeting audio is deleted");
        assert_eq!(db.meeting(meeting).unwrap().1.len(), 1, "its transcript stays");
        assert!(!old_note.exists() && new_note.exists());
        let _ = std::fs::remove_dir_all(data);
    }
}

/// IPC abuse (SECURITY.md): what a compromised or buggy UI could send to the commands that take
/// ids, paths and text. Each of these failed, or crashed, before its fix.
#[cfg(test)]
mod security_tests {
    use super::*;

    #[test]
    fn ids_are_one_plain_name() {
        for ok in ["moonshine-base-en", "18c3f2a9b1", "my-whisper.int8", "live1"] {
            assert!(plain_name(ok), "{ok}");
        }
        for bad in ["", ".", "..", ".trash", "../bingsu.db", "../../..", "/", "/Users/you", "a/b", "a\\b", "x\0y"] {
            assert!(!plain_name(bad), "{bad:?}");
        }
        let models = std::env::temp_dir().join(format!("bingsu-ids-{}/models", std::process::id()));
        std::fs::create_dir_all(&models).unwrap();
        assert!(!installed(&models, ".."), "the data folder isn't a model");
        assert!(!installed(&models, "/"), "nor is /");
        let _ = std::fs::remove_dir_all(models.parent().unwrap());
    }

    #[test]
    fn exports_only_write_their_own_kind_of_file() {
        let home = if cfg!(windows) { "C:/Users/you" } else { "/Users/you" }; // absolute needs a drive on Windows
        let at = |p: &str| format!("{home}/{p}");
        assert_eq!(save_path(&at("Desktop/Design review.md"), "md").unwrap(), PathBuf::from(at("Desktop/Design review.md")));
        assert!(save_path(&at("Desktop/note.WAV"), "wav").is_ok());
        for bad in [at(".zshrc"), at(".zshenv"), at("Library/LaunchAgents/x.plist"), at(".ssh/authorized_keys"), at("x.md.command"), at(".md"), "relative.md".into(), String::new(), at("x.wav")] {
            assert!(save_path(&bad, "md").is_err(), "{bad:?}");
        }
        assert!(save_path(&at("x.md"), "wav").is_err());
    }

    #[test]
    fn read_aloud_refuses_text_with_no_words() {
        // These normalize to nothing; `speak` indexed parts[0] and the release build aborts on panic.
        for empty in ["https://", "www.", "http://  ", "   ", ""] {
            assert!(speakable(empty).is_err(), "{empty:?}");
        }
        assert!(speakable(&"word ".repeat(MAX_SPEAK_CHARS)).is_err(), "too long");
        assert_eq!(speakable("See bingsu.dev today.").unwrap(), ["See bingsu dot dev today."]);
    }

    /// Unknown, negative and huge ids, SQL and FTS syntax, and megabytes of text.
    #[test]
    fn hostile_ids_and_text_reach_the_database_safely() {
        let dir = std::env::temp_dir().join(format!("bingsu-ipc-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = db::Db::open(&dir.join("bingsu.db")).unwrap();
        let real = db.create_meeting("Pricing").unwrap();
        for id in [-1, 0, i64::MAX, i64::MIN] {
            assert!(db.meeting(id).is_err());
            let _ = db.rename(id, "'; DROP TABLE meetings; --");
            let _ = db.set_notes(id, "x");
            let _ = db.trash(id, true);
            let _ = db.delete_meeting(id);
        }
        assert_eq!(db.meeting(real).unwrap().0.title, "Pricing", "other meetings untouched");
        let huge = "word ".repeat(200_000);
        db.save_note(&db::Note { id: "n1".into(), kind: "typed".into(), text: huge.clone(), created_at: 1, stats: None }).unwrap();
        assert_eq!(db.notes().unwrap()[0].text.len(), huge.len());
        db.rename(real, &huge).unwrap();
        for q in ["\" OR 1=1 --", "NEAR(a b)", "*", "title:x", "'; DROP TABLE notes; --", "\u{202E}gnp.exe", &"x".repeat(100_000)] {
            let _ = db.search(q);
            let _ = db.top_chunks(q, 12);
        }
        assert_eq!(db.counts().unwrap(), (1, 1));
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod help_tests {
    use super::*;

    /// Report a Bug: counts and the recent log, never content, and the home folder as ~.
    #[test]
    fn bug_report_has_no_content_and_no_home_path() {
        let dir = std::env::temp_dir().join(format!("bingsu-report-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let db = db::Db::open(&dir.join("bingsu.db")).unwrap();
        let secret = "purple giraffe protocol";
        let m = db.create_meeting(&format!("The {secret} sync")).unwrap();
        db.add_line(m, "them", 0, 1000, &format!("Let's talk about the {secret}.")).unwrap();
        db.set_notes(m, secret).unwrap();
        db.set_summary(m, secret, "Claude Code").unwrap();
        db.save_note(&db::Note { id: "n1".into(), kind: "dictated".into(), text: secret.into(), created_at: 1, stats: None }).unwrap();
        db.add_dictation(&db::Dictation { id: "d1".into(), text: secret.into(), app: Some("Slack".into()), created_at: 1, audio_secs: 1.0, has_audio: true }).unwrap();
        db.create_folder(secret, None, None, Some(m)).unwrap();
        let home = "/Users/tester";
        let log: String = (1..=50).map(|i| format!("[INFO] line {i}: saved {home}/Library/Application Support/app.bingsu/x\n")).collect();
        let head = format!("Bingsu 1.8.0 · macOS 26.1 (Apple silicon)\nModels in {home}/Library/models");

        let report = bug_report_text(&head, &db, &log, true, &format!("{home}/")).unwrap();
        assert!(!report.contains(home), "{report}");
        assert!(report.contains("~/Library/Application Support/app.bingsu/x") && report.contains("Models in ~/Library/models"), "{report}");
        assert!(!report.to_lowercase().contains("giraffe"), "no titles, transcripts, notes, dictations or folder names: {report}");
        assert!(report.contains("1 folder · 1 meeting · 1 note"), "{report}");
        assert!(report.contains("(40 lines)") && report.contains("line 50") && !report.contains("line 10:"), "the last 40 lines: {report}");
        let short = bug_report_text(&head, &db, &log, false, home).unwrap();
        assert!(!short.contains("line 50") && !short.contains("Recent log"), "{short}");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Reading permissions never prompts; this only has to return.
    #[test]
    fn permissions_read_without_asking() {
        let helper = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/bingsu-calendar");
        let real = if helper.exists() { calendar::status(&helper) } else { "unavailable".into() };
        for p in [permissions_now("unavailable"), permissions_now(&real)] {
            for s in [&p.microphone, &p.calendar] {
                assert!(["allowed", "denied", "not-asked"].contains(&s.as_str()), "{p:?}");
            }
        }
        assert_eq!(permissions_now("unavailable").calendar, "not-asked");
        let line = permissions_line(&Permissions { microphone: "allowed".into(), accessibility: false, calendar: "allowed".into() });
        assert_eq!(line, "Allowed: microphone, calendar · Not allowed: accessibility");
    }
}

// ---------- History: hotkey dictations (P10.3) ----------

#[tauri::command]
async fn dictations_list(state: State<'_, AppState>) -> Result<Vec<db::Dictation>, String> {
    state.db()?.dictations()
}

#[tauri::command]
async fn dictation_delete(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if !plain_name(&id) {
        return Err("Not a dictation.".into());
    }
    state.db()?.delete_dictation(&id)?;
    let _ = std::fs::remove_dir_all(data_dir(&app)?.join("dictations").join(&id));
    Ok(())
}

/// Save as note: the dictation becomes a note, with a copy of its audio.
#[tauri::command]
async fn dictation_to_note(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<db::Note, String> {
    let db = state.db()?;
    let d = db.dictations()?.into_iter().find(|d| d.id == id).ok_or("That dictation is gone.")?;
    let data = data_dir(&app)?;
    let note_id = format!("{:x}", now_ms());
    let from = voicerec::wav(&data.join("dictations").join(&d.id));
    let to = data.join("notes").join(&note_id);
    let audio = from.exists() && std::fs::create_dir_all(&to).is_ok() && std::fs::copy(&from, voicerec::wav(&to)).is_ok();
    let note = db::Note {
        id: note_id,
        kind: "dictated".into(),
        text: d.text,
        created_at: now_ms(),
        stats: Some(serde_json::json!({ "audio_secs": d.audio_secs, "process_ms": 0, "model": d.app.map(|a| format!("dictated into {a}")).unwrap_or_default(), "audio": audio })),
    };
    db.save_note(&note)?;
    let _ = app.emit("notes-changed", ());
    Ok(note)
}

// ---------- The Settings window (P10.5) ----------

/// Opens Settings inside the main window (D33), on `tab` if given, bringing the window forward.
pub(crate) fn open_settings_window(app: &AppHandle, tab: Option<&str>) {
    dictate::show_main(app);
    let _ = app.emit_to("main", "open-settings", tab);
}

/// The one level monitor running, if any.
static MONITOR: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

/// A live level from your mic or the computer's sound, for the meters in Settings. It runs until
/// `stop_monitor`, another monitor, or a minute, and returns whether it heard anything at all: macOS
/// gives silence, not an error, when access is off.
#[tauri::command]
async fn monitor(app: AppHandle, source: String, on_level: Channel<f32>) -> Result<bool, String> {
    let src = match source.as_str() {
        "mic" => meeting::Source::Mic(setting(&app, "input_device")),
        "system" => meeting::Source::System,
        _ => return Err("Not a sound source.".into()),
    };
    let stop = Arc::new(AtomicBool::new(false));
    if let Some(old) = MONITOR.lock().unwrap().replace(stop.clone()) {
        old.store(true, Ordering::Relaxed);
    }
    let timer = stop.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(60));
        timer.store(true, Ordering::Relaxed);
    });
    tauri::async_runtime::spawn_blocking(move || {
        let mut heard = false;
        meeting::capture(&src, &stop, &mut |chunk, _| {
            let rms = audio::rms(chunk);
            heard |= rms > 0.0;
            let _ = on_level.send(audio::level(rms));
        })
        .map(|_| heard)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn stop_monitor() {
    if let Some(stop) = MONITOR.lock().unwrap().take() {
        stop.store(true, Ordering::Relaxed);
    }
}

/// Asks macOS for Accessibility: it adds Bingsu to the list and offers to open System Settings.
/// Returns whether it's already allowed.
#[tauri::command]
async fn ask_accessibility() -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::c_void;
        #[link(name = "ApplicationServices", kind = "framework")]
        unsafe extern "C" {
            static kAXTrustedCheckOptionPrompt: *const c_void;
            fn AXIsProcessTrustedWithOptions(options: *const c_void) -> bool;
        }
        #[link(name = "CoreFoundation", kind = "framework")]
        unsafe extern "C" {
            static kCFBooleanTrue: *const c_void;
            static kCFTypeDictionaryKeyCallBacks: u8;
            static kCFTypeDictionaryValueCallBacks: u8;
            fn CFDictionaryCreate(alloc: *const c_void, keys: *const *const c_void, values: *const *const c_void, n: isize, kcb: *const u8, vcb: *const u8) -> *const c_void;
            fn CFRelease(cf: *const c_void);
        }
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let options = CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), values.as_ptr(), 1, &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
            let trusted = AXIsProcessTrustedWithOptions(options);
            CFRelease(options);
            trusted
        }
    }
    #[cfg(not(target_os = "macos"))]
    true
}

/// Microphone access as macOS has it: "authorized", "denied", "restricted" or "notDetermined".
#[tauri::command]
async fn mic_status() -> &'static str {
    mic_authorization()
}

/// Reads the status only; it never asks.
fn mic_authorization() -> &'static str {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::{c_char, c_void};
        #[link(name = "AVFoundation", kind = "framework")]
        unsafe extern "C" {
            static AVMediaTypeAudio: *const c_void;
        }
        #[link(name = "objc")]
        unsafe extern "C" {
            fn objc_getClass(name: *const c_char) -> *const c_void;
            fn sel_registerName(name: *const c_char) -> *const c_void;
            fn objc_msgSend();
        }
        // [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio]
        let status = unsafe {
            let send: extern "C" fn(*const c_void, *const c_void, *const c_void) -> isize = std::mem::transmute(objc_msgSend as *const ());
            send(objc_getClass(c"AVCaptureDevice".as_ptr()), sel_registerName(c"authorizationStatusForMediaType:".as_ptr()), AVMediaTypeAudio)
        };
        match status {
            3 => "authorized",
            2 => "denied",
            1 => "restricted",
            _ => "notDetermined",
        }
    }
    // Windows: Settings → Privacy & security → Microphone, for everyone and for desktop apps.
    #[cfg(windows)]
    {
        use winreg::RegKey;
        use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
        const STORE: &str = r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone";
        let denied = |hive, path: &str| RegKey::predef(hive).open_subkey(path).and_then(|k| k.get_value::<String, _>("Value")).is_ok_and(|v| v == "Deny");
        if denied(HKEY_LOCAL_MACHINE, STORE) || denied(HKEY_CURRENT_USER, STORE) || denied(HKEY_CURRENT_USER, &format!("{STORE}\\NonPackaged")) {
            return "denied";
        }
        "authorized"
    }
    // Linux has no microphone permission.
    #[cfg(not(any(target_os = "macos", windows)))]
    "authorized"
}

/// The audio files for a note, a dictation or a meeting, if they're still kept (P10.2).
#[tauri::command]
async fn audio_paths(app: AppHandle, kind: String, id: String) -> Result<Vec<String>, String> {
    if !plain_name(&id) {
        return Err("Not a recording.".into());
    }
    let data = data_dir(&app)?;
    let files = match kind.as_str() {
        "note" => vec![voicerec::wav(&data.join("notes").join(&id))],
        "dictation" => vec![voicerec::wav(&data.join("dictations").join(&id))],
        "meeting" => vec![data.join("meetings").join(&id).join("me.wav"), data.join("meetings").join(&id).join("them.wav")],
        _ => return Err("Not a recording.".into()),
    };
    Ok(files.into_iter().filter(|f| f.exists()).map(|f| f.to_string_lossy().to_string()).collect())
}

// ---------- Notes and meetings (Phase 6) ----------

/// `BINGSU_DATA_DIR` (so dev runs never touch your real meetings), or the app data folder.
pub(crate) fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(dir) = std::env::var_os("BINGSU_DATA_DIR") {
        return Ok(PathBuf::from(dir));
    }
    app.path().app_local_data_dir().map_err(|e| e.to_string())
}

fn meeting_dir(app: &AppHandle, id: i64) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("meetings").join(id.to_string()))
}

#[tauri::command]
async fn notes_list(state: State<'_, AppState>) -> Result<Vec<db::Note>, String> {
    state.db()?.notes()
}

#[tauri::command]
async fn note_save(state: State<'_, AppState>, note: db::Note) -> Result<(), String> {
    if !plain_name(&note.id) {
        return Err("Not a note.".into());
    }
    state.db()?.save_note(&note)
}

/// Deleting a note moves it to the Trash for 30 days, with its recording; Undo saves it back.
#[tauri::command]
async fn note_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    if !plain_name(&id) {
        return Err("Not a note.".into());
    }
    state.db()?.trash_note(&id)
}

#[tauri::command]
async fn notes_trashed(state: State<'_, AppState>) -> Result<Vec<db::TrashedNote>, String> {
    state.db()?.trashed_notes()
}

#[tauri::command]
async fn note_restore(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db()?.restore_note(&id)?;
    let _ = app.emit("notes-changed", ());
    Ok(())
}

/// Delete forever, from the Trash: the note and its recording.
#[tauri::command]
async fn note_delete_forever(app: AppHandle, state: State<'_, AppState>, id: String) -> Result<(), String> {
    if !plain_name(&id) {
        return Err("Not a note.".into());
    }
    state.db()?.delete_note(&id)?;
    if let Ok(dir) = notes_audio_dir(&app) {
        let _ = std::fs::remove_dir_all(dir.join(&id));
    }
    Ok(())
}

#[tauri::command]
async fn search(state: State<'_, AppState>, q: String) -> Result<Vec<db::Hit>, String> {
    state.db()?.search(&q)
}

#[derive(Serialize, Clone)]
struct LineEvent {
    line: db::Line,
}

#[tauri::command]
async fn start_meeting(app: AppHandle, state: State<'_, AppState>, title: Option<String>, event: Option<calendar::Event>) -> Result<i64, String> {
    if state.meeting.lock().unwrap().is_some() {
        return Err("A meeting is already recording.".into());
    }
    if state.stt.read().unwrap().is_none() {
        return Err("Pick a speech model first.".into());
    }
    state.stop_playback();
    let db = state.db()?;
    // A recording started near a calendar event takes its title and attendees (P8.6).
    let event = event.or_else(|| {
        let events = known_events(&app);
        calendar::nearby_event(now_ms(), &events).cloned()
    });
    let title = title.filter(|t| !t.trim().is_empty()).or_else(|| event.as_ref().map(|e| e.title.clone())).unwrap_or_else(|| "Meeting".into());
    let id = db.create_meeting(&title)?;
    if let Some(e) = &event {
        let people: Vec<(String, String)> = e.attendees.iter().map(|p| (p.email.clone(), p.name.clone())).collect();
        db.set_event(id, &title, &serde_json::to_string(e).unwrap_or_default(), &people)?;
    }
    let dir = meeting_dir(&app, id)?;
    // Slow machines record now and transcribe after (P6.5).
    let accuracy: HashMap<String, Accuracy> = setting(&app, "accuracy").unwrap_or_default();
    let stt_id = state.stt_id.lock().unwrap().clone().unwrap_or_default();
    let live = accuracy.get(&stt_id).is_none_or(|a| a.rtf <= 0.5);
    let profile: Option<voicecheck::Profile> = setting(&app, "profile");
    let gate = *state.gate.lock().unwrap();
    let heard = Arc::new(Mutex::new(Instant::now()));
    let last = heard.clone();
    let settings = meeting::Settings {
        dir,
        vad: vad_model(&app),
        gate,
        pause_secs: profile.map_or(0.8, |p| p.pause_secs),
        live,
        level: Some(Arc::new(move |rms| {
            if rms > gate {
                *last.lock().unwrap() = Instant::now();
            }
        })),
    };
    // Fake audio for tests and demos (P6.9), else your mic and the computer's sound.
    let tracks = match std::env::var_os("BINGSU_FAKE_AUDIO") {
        Some(dir) => {
            let dir = PathBuf::from(dir);
            vec![
                meeting::Track { name: "me", source: meeting::Source::File(dir.join("me.wav"), 1.0) },
                meeting::Track { name: "them", source: meeting::Source::File(dir.join("them.wav"), 1.0) },
            ]
        }
        None => vec![
            meeting::Track { name: "me", source: meeting::Source::Mic(setting(&app, "input_device")) },
            meeting::Track { name: "them", source: meeting::Source::System },
        ],
    };
    let transcribe = transcriber(&app);
    let recent: Arc<Mutex<Vec<db::Line>>> = Arc::new(Mutex::new(vec![]));
    let liner = app.clone();
    let on_line: meeting::OnLine = Arc::new(move |track: &str, start, end, text| {
        let state = liner.state::<AppState>();
        let Ok(db) = state.db() else { return };
        let Ok(mut line) = db.add_line(id, track, start, end, &text) else { return };
        let mut recent = recent.lock().unwrap();
        recent.retain(|l| l.end_ms > start - 10_000);
        let them: Vec<(i64, i64, String)> = recent.iter().filter(|l| l.track == "them").map(|l| (l.start_ms, l.end_ms, l.text.clone())).collect();
        if track == "me" && meeting::is_echo(&line.text, start, end, &them) {
            let _ = db.set_hidden(line.id, true);
            line.hidden = true;
        } else if track == "them" {
            // A "them" line can arrive after the echo it explains.
            let them_now = [(start, end, text.clone())];
            for l in recent.iter_mut().filter(|l| l.track == "me" && !l.hidden) {
                if meeting::is_echo(&l.text, l.start_ms, l.end_ms, &them_now) {
                    let _ = db.set_hidden(l.id, true);
                    l.hidden = true;
                    let _ = liner.emit("meeting-line", LineEvent { line: l.clone() });
                }
            }
        }
        recent.push(line.clone());
        let _ = liner.emit("meeting-line", LineEvent { line });
    });
    let behind = app.clone();
    let recorder = meeting::Recorder::start(settings, tracks, transcribe, on_line, Arc::new(move || {
        let _ = behind.emit("meeting-behind", ());
    }))?;
    *state.meeting.lock().unwrap() = Some(ActiveMeeting { id, recorder, heard });
    // On a smaller Mac, give the notes model's memory to the recording if it's sitting idle.
    if ram_gb() < 28 && let Some(l) = state.llm.get() {
        l.stop_if_free();
    }
    log::info!("meeting {id} started (live: {live})");
    // The tray and the pill show the timer while you're in other apps (P6.7).
    let ticker = app.clone();
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_millis(1000));
        let state = ticker.state::<AppState>();
        let info = state.meeting.lock().unwrap().as_ref().map(|m| (m.id, m.recorder.started.elapsed().as_secs(), m.recorder.paused.load(Ordering::Relaxed)));
        match info {
            Some((mid, secs, paused)) if mid == id => {
                let label = format!("Recording · {}:{:02}", secs / 60, secs % 60);
                dictate::set_tray_status(&ticker, if paused { "Paused" } else { &label }, true);
                dictate::pill(&ticker, dictate::PillState { state: "listening", level: if paused { 0.0 } else { 0.35 }, secs: secs as f32, text: None });
            }
            _ => {
                dictate::set_tray_status(&ticker, "Ready", false);
                dictate::pill(&ticker, dictate::PillState { state: "hidden", level: 0.0, secs: 0.0, text: None });
                break;
            }
        }
    });
    Ok(id)
}

#[derive(Serialize)]
struct ActiveInfo {
    id: i64,
    secs: f32,
    paused: bool,
    errors: Vec<String>,
}

#[tauri::command]
async fn active_meeting(state: State<'_, AppState>) -> Result<Option<ActiveInfo>, String> {
    Ok(state.meeting.lock().unwrap().as_ref().map(|m| ActiveInfo {
        id: m.id,
        secs: m.recorder.started.elapsed().as_secs_f32(),
        paused: m.recorder.paused.load(Ordering::Relaxed),
        errors: m.recorder.errors.lock().unwrap().clone(),
    }))
}

#[tauri::command]
async fn pause_meeting(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    let guard = state.meeting.lock().unwrap();
    let m = guard.as_ref().ok_or("No meeting is recording.")?;
    m.recorder.paused.store(paused, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
async fn finish_meeting(app: AppHandle) -> Result<i64, String> {
    finish_active(&app)
}

/// Finish, from the button or from call detection once the call is over.
fn finish_active(app: &AppHandle) -> Result<i64, String> {
    let state = app.state::<AppState>();
    let active = state.meeting.lock().unwrap().take().ok_or("No meeting is recording.")?;
    let id = active.id;
    let progress = app.clone();
    dictate::tray_mood("thinking");
    let finished = active.recorder.finish(&move |p| {
        let _ = progress.emit("meeting-progress", p);
    });
    dictate::tray_mood(if finished.is_ok() { "giggle" } else { "idle" });
    finished?;
    state.db()?.finish_meeting(id, None)?;
    // Chunks for Ask, then the summary in the background, but only with an AI on this Mac: an
    // online one waits for you to press Summarize (P7.4, P7.5, D23).
    let (_, lines) = state.db()?.meeting(id)?;
    state.db()?.set_chunks(id, &llm::chunks(&lines))?;
    let local = ai_choice(app).is_some_and(|a| !ai_online(&a) && (a != "own" || notes_model(app).is_ok()));
    if local && !lines.is_empty() {
        let bg = app.clone();
        std::thread::spawn(move || {
            // On a smaller Mac, the notes model waits until no meeting is recording (Yogurt #82).
            while ram_gb() < 28 && bg.state::<AppState>().meeting.lock().unwrap().is_some() {
                std::thread::sleep(Duration::from_secs(5));
            }
            let _ = run_summary(&bg, id);
        });
    }
    // Keep meeting audio off: delete the WAVs once the transcript is saved (P6.3).
    if keep_meeting_audio(app) == 0 {
        let dir = meeting_dir(app, id)?;
        let _ = std::fs::remove_file(dir.join("me.wav"));
        let _ = std::fs::remove_file(dir.join("them.wav"));
    }
    log::info!("meeting {id} finished");
    Ok(id)
}

#[tauri::command]
async fn meetings(state: State<'_, AppState>, trashed: bool) -> Result<Vec<db::Meeting>, String> {
    state.db()?.meetings(trashed)
}

#[derive(Serialize)]
struct MeetingDetail {
    meeting: db::Meeting,
    lines: Vec<db::Line>,
    has_audio: bool,
}

#[tauri::command]
async fn meeting(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<MeetingDetail, String> {
    let (meeting, lines) = state.db()?.meeting(id)?;
    Ok(MeetingDetail { meeting, lines, has_audio: meeting_dir(&app, id)?.join("me.wav").exists() })
}

#[tauri::command]
async fn rename_meeting(state: State<'_, AppState>, id: i64, title: String) -> Result<(), String> {
    state.db()?.rename(id, title.trim())
}

#[tauri::command]
async fn set_meeting_notes(state: State<'_, AppState>, id: i64, notes: String) -> Result<(), String> {
    state.db()?.set_notes(id, &notes)
}

#[tauri::command]
async fn trash_meeting(app: AppHandle, state: State<'_, AppState>, id: i64, trashed: bool) -> Result<(), String> {
    folders_changed(&app, state.db()?.trash(id, trashed))
}

#[tauri::command]
async fn delete_meeting(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<(), String> {
    folders_changed(&app, state.db()?.delete_meeting(id))?;
    let _ = std::fs::remove_dir_all(meeting_dir(&app, id)?);
    Ok(())
}

// ---------- Folders (v1.8) ----------

/// Every window hears about a change to folders or filing, or a meeting leaving or coming back.
fn folders_changed<T>(app: &AppHandle, done: Result<T, String>) -> Result<T, String> {
    if done.is_ok() {
        let _ = app.emit("folders-changed", ());
    }
    done
}

#[tauri::command]
async fn folders(state: State<'_, AppState>) -> Result<Vec<db::Folder>, String> {
    state.db()?.folders()
}

#[tauri::command]
async fn create_folder(app: AppHandle, state: State<'_, AppState>, name: String, icon: Option<String>, color: Option<String>, meeting_id: Option<i64>) -> Result<db::Folder, String> {
    folders_changed(&app, state.db()?.create_folder(&name, icon, color, meeting_id))
}

#[tauri::command]
async fn rename_folder(app: AppHandle, state: State<'_, AppState>, id: i64, name: String) -> Result<db::Folder, String> {
    folders_changed(&app, state.db()?.rename_folder(id, &name))
}

#[tauri::command]
async fn set_folder_icon(app: AppHandle, state: State<'_, AppState>, id: i64, icon: Option<String>, color: Option<String>) -> Result<db::Folder, String> {
    folders_changed(&app, state.db()?.set_folder_icon(id, icon, color))
}

#[tauri::command]
async fn move_folder(app: AppHandle, state: State<'_, AppState>, id: i64, to: i64) -> Result<Vec<db::Folder>, String> {
    folders_changed(&app, state.db()?.move_folder(id, to))
}

#[tauri::command]
async fn delete_folder(app: AppHandle, state: State<'_, AppState>, id: i64) -> Result<(), String> {
    folders_changed(&app, state.db()?.delete_folder(id))
}

#[tauri::command]
async fn file_meeting(app: AppHandle, state: State<'_, AppState>, meeting_id: i64, folder_id: i64, filed: bool) -> Result<Vec<i64>, String> {
    folders_changed(&app, state.db()?.file_meeting(meeting_id, folder_id, filed))
}

#[tauri::command]
async fn meeting_folders(state: State<'_, AppState>, meeting_id: i64) -> Result<Vec<i64>, String> {
    state.db()?.meeting_folders(meeting_id)
}

#[tauri::command]
async fn folder_meetings(state: State<'_, AppState>, folder_id: i64, query: Option<String>) -> Result<Vec<db::Meeting>, String> {
    state.db()?.folder_meetings(folder_id, query.as_deref())
}

// ---------- Home (v1.8) ----------

#[tauri::command]
async fn home_stats(state: State<'_, AppState>, since_ms: i64) -> Result<db::HomeStats, String> {
    state.db()?.home_stats(since_ms)
}

#[tauri::command]
async fn export_meeting(state: State<'_, AppState>, id: i64, path: String) -> Result<(), String> {
    let path = save_path(&path, "md")?;
    let (m, lines) = state.db()?.meeting(id)?;
    db::write_atomic(&path, &db::markdown(&m, &lines))
}

#[derive(Serialize)]
struct StorageCounts {
    notes: i64,
    meetings: i64,
    audio_bytes: u64,
}

#[tauri::command]
async fn storage_counts(app: AppHandle, state: State<'_, AppState>) -> Result<StorageCounts, String> {
    let (notes, meetings) = state.db()?.counts()?;
    Ok(StorageCounts { notes, meetings, audio_bytes: downloads::dir_size(&data_dir(&app)?.join("meetings")) })
}

/// Delete all (P6.8): notes, meetings and recordings; models and settings stay.
#[tauri::command]
async fn delete_everything(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    if state.meeting.lock().unwrap().is_some() {
        return Err("Finish the meeting that's recording first.".into());
    }
    state.db()?.delete_everything()?;
    let _ = app.emit("folders-changed", ());
    let _ = app.emit("activity-changed", ());
    let _ = std::fs::remove_dir_all(data_dir(&app)?.join("meetings"));
    log::info!("deleted every note, meeting and recording");
    Ok(())
}

/// Opens the database, recovers meetings left recording by a crash, purges old trash and copies
/// notes.json in on first run (P6.2, P6.3, P6.8).
fn open_storage(app: &AppHandle) -> Result<(), String> {
    let dir = data_dir(app)?;
    let db = db::Db::open(&dir.join("bingsu.db"))?;
    let _ = std::fs::remove_dir_all(dir.join("notes").join(".trash"));
    for id in db.recover()? {
        log::warn!("meeting {id} was left recording by a crash; kept what was saved");
    }
    for id in db.expired_trash()? {
        let _ = db.delete_meeting(id);
        let _ = std::fs::remove_dir_all(dir.join("meetings").join(id.to_string()));
    }
    for id in db.purge_trashed_notes()? {
        if plain_name(&id) {
            let _ = std::fs::remove_dir_all(dir.join("notes").join(&id));
        }
    }
    let notes_json = app.path().app_data_dir().map_err(|e| e.to_string())?.join("notes.json");
    if let Ok(raw) = std::fs::read_to_string(&notes_json) {
        let notes: Vec<db::Note> = serde_json::from_str::<serde_json::Value>(&raw)
            .ok()
            .and_then(|v| serde_json::from_value(v.get("notes")?.clone()).ok())
            .unwrap_or_default();
        let copied = db.import_notes(&notes)?;
        if copied > 0 {
            log::info!("copied {copied} notes from notes.json into the database (notes.json kept)");
        }
    }
    let db = Arc::new(db);
    // P9.6: AI apps read through a socket only your account can open. It listens even while
    // access is off, so an app that tries is told where to turn it on.
    mcp::ON.store(setting(app, "ai_apps").unwrap_or(false), Ordering::Relaxed);
    if let Err(e) = mcp::serve(db.clone(), &dir.join("mcp.sock")) {
        log::warn!("AI apps: {e}");
    }
    let _ = app.state::<AppState>().db.set(db);
    Ok(())
}

// ---------- Calendar (Phase 8) ----------

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// A file shipped in the app's resources (or next to the sources in dev builds).
fn resource(app: &AppHandle, name: &str) -> Option<PathBuf> {
    let bundled = app.path().resource_dir().ok().map(|d| d.join("resources").join(name));
    let dev = cfg!(debug_assertions).then(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources").join(name));
    bundled.into_iter().chain(dev).find(|p| p.exists())
}

/// The EventKit helper (Phase 8).
fn calendar_helper(app: &AppHandle) -> Option<PathBuf> {
    resource(app, "bingsu-calendar")
}

/// Silero VAD's model (P4.5), shipped in the app.
pub(crate) fn vad_model(app: &AppHandle) -> Option<PathBuf> {
    resource(app, "silero_vad.onnx")
}

fn calendar_on(app: &AppHandle) -> bool {
    setting(app, "calendar_on").unwrap_or(false)
}

/// Events from yesterday through the next 7 days, re-read when older than 15 minutes (or `force`).
/// Kept in memory only, never written to disk.
fn cached_events(app: &AppHandle, force: bool) -> Vec<calendar::Event> {
    let state = app.state::<AppState>();
    let now = now_ms();
    {
        let cache = state.events.lock().unwrap();
        if !force && now - cache.1 < 15 * 60_000 {
            return cache.0.clone();
        }
    }
    if !calendar_on(app) {
        return vec![];
    }
    let day = 24 * 3600 * 1000;
    let read = if CALENDAR_LINK {
        read_link(now - day, now + 8 * day)
    } else {
        let Some(helper) = calendar_helper(app) else { return vec![] };
        let ids: Vec<String> = setting(app, "calendars").unwrap_or_default();
        calendar::events(&helper, now - day, now + 8 * day, &ids)
    };
    match read {
        Ok(events) => {
            *state.events.lock().unwrap() = (events.clone(), now);
            update_tray_next(app, &events);
            events
        }
        Err(e) => {
            log::warn!("calendar: {e}");
            vec![]
        }
    }
}

/// The events already read, for the reminders, call detection and naming a recording. A calendar link
/// is never fetched from here: it's read only when Bingsu opens, when Meetings opens with a copy older
/// than 15 minutes, and on Refresh (P8.2, no background polling).
fn known_events(app: &AppHandle) -> Vec<calendar::Event> {
    if CALENDAR_LINK {
        return app.state::<AppState>().events.lock().unwrap().0.clone();
    }
    cached_events(app, false)
}

/// Windows and Linux read a private calendar link you paste (P8.2); the Mac reads its own calendars.
const CALENDAR_LINK: bool = cfg!(not(target_os = "macos"));

#[cfg(not(target_os = "macos"))]
fn read_link(from: i64, to: i64) -> Result<Vec<calendar::Event>, String> {
    let link = ics::link().ok_or("Paste your calendar's address again.")?;
    ics::events(&ics::fetch(&ics::normalize(&link)?)?, from, to)
}
#[cfg(target_os = "macos")]
fn read_link(_: i64, _: i64) -> Result<Vec<calendar::Event>, String> {
    Err("unused on the Mac".into())
}

/// authorized, denied, notDetermined, restricted, or unavailable. A link counts as authorized once saved.
fn calendar_status(app: &AppHandle) -> String {
    if CALENDAR_LINK {
        return if calendar_on(app) { "authorized" } else { "notDetermined" }.into();
    }
    calendar_helper(app).map_or_else(|| "unavailable".into(), |h| calendar::status(&h))
}

fn update_tray_next(app: &AppHandle, events: &[calendar::Event]) {
    let now = now_ms();
    let next = calendar::next_event(now, events).filter(|e| e.start - now < 12 * 3600 * 1000);
    dictate::set_tray_next(app, next.map(|e| (format!("Record: {} · {}", e.title, local_time(e.start)), e.clone())));
}

/// "10:30" in the computer's time zone.
fn local_time(ms: i64) -> String {
    use chrono::TimeZone;
    chrono::Local.timestamp_millis_opt(ms).single().map(|t| t.format("%H:%M").to_string()).unwrap_or_default()
}

#[derive(Serialize)]
struct CalendarState {
    /// "mac" (the Mac's own calendars) or "link" (a private iCal address, Windows and Linux).
    source: &'static str,
    /// authorized, denied, notDetermined, restricted, or unavailable (no helper)
    status: String,
    on: bool,
    calendars: Vec<calendar::CalendarInfo>,
    selected: Vec<String>,
    updated: i64,
}

#[tauri::command]
async fn calendar_state(app: AppHandle, state: State<'_, AppState>) -> Result<CalendarState, String> {
    let updated = state.events.lock().unwrap().1;
    if CALENDAR_LINK {
        return Ok(CalendarState { source: "link", status: calendar_status(&app), on: calendar_on(&app), calendars: vec![], selected: vec![], updated });
    }
    let Some(helper) = calendar_helper(&app) else {
        return Ok(CalendarState { source: "mac", status: "unavailable".into(), on: false, calendars: vec![], selected: vec![], updated: 0 });
    };
    let status = calendar::status(&helper);
    let calendars = if status == "authorized" { calendar::calendars(&helper).unwrap_or_default() } else { vec![] };
    Ok(CalendarState { source: "mac", status, on: calendar_on(&app), calendars, selected: setting(&app, "calendars").unwrap_or_default(), updated })
}

/// P8.2: checks the pasted address really is a calendar, then keeps it in the keychain, never in a
/// settings file or a log, and never sends it back.
#[tauri::command]
async fn calendar_link(app: AppHandle, state: State<'_, AppState>, link: String) -> Result<String, String> {
    #[cfg(target_os = "macos")]
    {
        let _ = (app, state, link);
        Err("On a Mac, Bingsu reads the calendars in the Calendar app.".into())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let url = ics::normalize(&link)?;
        let now = now_ms();
        let day = 24 * 3600 * 1000;
        let events = ics::events(&ics::fetch(&url)?, now - day, now + 8 * day)?;
        ics::save(url.as_str())?;
        set_setting(&app, "calendar_on", true);
        set_setting(&app, "calendar_host", url.host_str().unwrap_or(""));
        *state.events.lock().unwrap() = (events.clone(), now);
        update_tray_next(&app, &events);
        log::info!("calendar link added: {} events this week", events.len());
        Ok("authorized".into())
    }
}

/// Connect calendar: macOS asks once; Bingsu only ever reads.
#[tauri::command]
async fn calendar_connect(app: AppHandle) -> Result<String, String> {
    if CALENDAR_LINK {
        return Err("Paste your calendar's iCal address to connect it.".into());
    }
    let helper = calendar_helper(&app).ok_or("The calendar helper is missing from this build.")?;
    let status = calendar::request(&helper);
    if status == "authorized" {
        set_setting(&app, "calendar_on", true);
        cached_events(&app, true);
    }
    Ok(status)
}

#[tauri::command]
async fn calendar_disconnect(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    set_setting(&app, "calendar_on", false);
    #[cfg(not(target_os = "macos"))]
    {
        ics::forget();
        set_setting(&app, "calendar_host", "");
    }
    *state.events.lock().unwrap() = (vec![], 0);
    dictate::set_tray_next(&app, None);
    Ok(())
}

#[tauri::command]
async fn calendar_select(app: AppHandle, ids: Vec<String>) -> Result<(), String> {
    set_setting(&app, "calendars", &ids);
    cached_events(&app, true);
    Ok(())
}

#[derive(Serialize)]
struct EventsReply {
    events: Vec<calendar::Event>,
    updated: i64,
}

/// Events for the agenda panel. `refresh` re-reads now; otherwise the 15-minute copy is used.
#[tauri::command]
async fn calendar_events(app: AppHandle, state: State<'_, AppState>, refresh: Option<bool>) -> Result<EventsReply, String> {
    let events = cached_events(&app, refresh.unwrap_or(false));
    Ok(EventsReply { events, updated: state.events.lock().unwrap().1 })
}

/// P8.7: one notification when an event with other people starts and nothing is recording.
fn remind(app: &AppHandle) {
    use tauri_plugin_notification::NotificationExt;
    if !calendar_on(app) || !setting::<bool>(app, "remind").unwrap_or(true) {
        return;
    }
    let state = app.state::<AppState>();
    if state.meeting.lock().unwrap().is_some() {
        return;
    }
    let now = now_ms();
    for e in known_events(app).iter().filter(|e| !e.attendees.is_empty() && e.start <= now + 60_000 && e.start >= now - 2 * 60_000) {
        if !state.reminded.lock().unwrap().insert(e.id.clone()) {
            continue;
        }
        // The call that follows is the same meeting: don't ask twice.
        state.calls_asked.lock().unwrap().insert(format!("event:{}:{}", e.id, e.start));
        let _ = app.notification().builder().title("Bingsu").body(format!("{} is starting. Record it?", e.title)).show();
        let _ = app.emit("event-starting", e.clone());
        log::info!("reminded about an event starting at {}", e.start);
    }
}

// ---------- Call detection ----------

#[derive(Serialize)]
struct CallState {
    /// macOS 14.2 or later: Core Audio can say which apps hold the microphone.
    supported: bool,
}

/// The first name on this computer's account, to fill in the first run's name field. Only ever shown,
/// never sent. Where the account has no full name, nothing: a login name isn't a first name.
#[tauri::command]
async fn account_name() -> String {
    let (real, login) = (whoami::realname(), whoami::username());
    if real.trim().is_empty() || real == login {
        return String::new();
    }
    real.split_whitespace().next().unwrap_or("").chars().take(40).collect()
}

#[tauri::command]
async fn call_state() -> Result<CallState, String> {
    Ok(CallState { supported: calls::on_mic().is_some() })
}

/// Watches which apps hold the microphone. A call starting offers to record it (once per call); a
/// recording that saw a call finishes by itself once the call app has let go of the mic and both sides
/// have been quiet for a minute. Never records on its own.
fn watch_calls(app: &AppHandle) {
    let (mut seen, mut off_since, mut no_call_since) = (false, None::<Instant>, Instant::now());
    loop {
        let state = app.state::<AppState>();
        let recording = state.meeting.lock().unwrap().as_ref().map(|m| (m.id, *m.heard.lock().unwrap()));
        std::thread::sleep(Duration::from_millis(if recording.is_some() { 1500 } else { 3000 }));
        if !setting::<bool>(app, "call_detect").unwrap_or(true) {
            continue;
        }
        let Some(list) = calls::on_mic() else { return }; // before macOS 14.2 there's nothing to watch
        let on: Vec<calls::OnMic> = list.iter().map(|(pid, id)| calls::OnMic {
            bundle_id: id.clone(),
            title: calls::app_of(id).filter(|(a, _)| a.browser).and_then(|(a, _)| calls::call_title(*pid, a)),
        }).collect();
        let events = if calendar_on(app) { known_events(app) } else { vec![] };
        let event = calendar::nearby_event(now_ms(), &events).filter(|e| !e.attendees.is_empty()).map(|e| (e.id.as_str(), e.start, e.title.as_str()));
        let call_now = calls::decide(&on, event, &Default::default(), &calls::running);
        if call_now.is_some() {
            no_call_since = Instant::now();
        } else if no_call_since.elapsed() > calls::QUIET {
            state.calls_asked.lock().unwrap().clear(); // that call is over: the next one is new
        }
        match recording {
            None => {
                (seen, off_since) = (false, None);
                let asked = state.calls_asked.lock().unwrap().clone();
                if let Some(p) = calls::decide(&on, event, &asked, &calls::running) {
                    state.calls_asked.lock().unwrap().insert(p.key.clone());
                    log::info!("call started in {}", p.app);
                    use tauri_plugin_notification::NotificationExt;
                    let body = match &p.title {
                        Some(t) => format!("{t} started on {}. Record it?", p.app),
                        None => format!("A {} call started. Record it?", p.app),
                    };
                    let _ = app.notification().builder().title("Bingsu").body(body).show();
                    let _ = app.emit("call-started", p);
                }
            }
            Some((id, heard)) => {
                if let Some(p) = call_now {
                    // Any recording during a call is that call's, however it was started (Yogurt #100).
                    state.calls_asked.lock().unwrap().insert(p.key);
                    (seen, off_since) = (true, None);
                } else if seen {
                    let off = off_since.get_or_insert_with(Instant::now).elapsed();
                    if calls::call_gone(seen, off, heard.elapsed()) {
                        (seen, off_since) = (false, None);
                        let title = state.db().ok().and_then(|db| db.meeting(id).ok()).map(|(m, _)| m.title).unwrap_or_default();
                        match finish_active(app) {
                            Ok(id) => {
                                log::info!("call over: meeting {id} finished by itself");
                                use tauri_plugin_notification::NotificationExt;
                                let _ = app.notification().builder().title("Bingsu").body(format!("The call ended, so Bingsu saved \"{title}\".")).show();
                                let _ = app.emit("meeting-ended", id);
                            }
                            Err(e) => log::warn!("couldn't finish after the call: {e}"),
                        }
                    }
                }
            }
        }
    }
}

// ---------- Local AI notes (Phase 7) ----------

fn ram_gb() -> u64 {
    let mut sys = sysinfo::System::new();
    sys.refresh_memory();
    sys.total_memory() / 1_073_741_824
}

/// The llama-server binary and the chosen notes model's .gguf, if both are downloaded.
fn notes_model(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let models = models_dir(app)?;
    let binary = llm::find_binary(&models.join(llm::ENGINE_ID)).ok_or("Download the notes engine first (Settings → Models → Notes).")?;
    let chosen: Option<String> = setting(app, "llm_model");
    let id = chosen
        .filter(|id| installed(&models, id))
        .or_else(|| catalog::catalog().models.iter().filter(|m| m.role == Role::Llm).map(|m| m.id.clone()).find(|id| installed(&models, id)))
        .ok_or("Download a notes model first (Settings → Models → Notes).")?;
    let model = llm::model_file(&models.join(&id)).ok_or_else(|| format!("{id} has no .gguf file."))?;
    Ok((binary, model))
}

#[derive(Serialize)]
struct LlmState {
    engine: bool,
    model_id: Option<String>,
    ready: bool,
    running: bool,
    ram_gb: u64,
    recommended: &'static str,
}

#[tauri::command]
async fn llm_state(app: AppHandle, state: State<'_, AppState>) -> Result<LlmState, String> {
    let models = models_dir(&app)?;
    let ram = ram_gb();
    Ok(LlmState {
        engine: llm::find_binary(&models.join(llm::ENGINE_ID)).is_some(),
        model_id: setting(&app, "llm_model"),
        ready: notes_model(&app).is_ok(),
        running: state.llm.get().is_some_and(|l| l.running()),
        ram_gb: ram,
        recommended: llm::recommend(ram),
    })
}

#[derive(Serialize, Clone)]
struct StreamEvent {
    id: i64,
    token: Option<String>,
    done: bool,
    error: Option<String>,
}

/// P7.7 Your tone: after a dictation lands in an app with a style set, the AI on this Mac tidies it and
/// the tidied text replaces it (⌘Z brings yours back). Off by default; never with an online AI, so
/// dictation never leaves the Mac; and only if the answer comes within 4 s and you're still in that app.
pub(crate) fn retone(app: &AppHandle, raw: &str, front: Option<String>) {
    if !setting::<bool>(app, "tone_on").unwrap_or(false) || raw.chars().count() > 600 {
        return;
    }
    let Some(front) = front else { return };
    let tones: HashMap<String, String> = setting(app, "tones").unwrap_or_default();
    let Some(prompt) = tones.get(&front).and_then(|s| llm::tone_prompt(s)) else { return };
    if ai_choice(app).is_none_or(|a| ai_online(&a)) {
        return;
    }
    let Ok((brain, _)) = brain(app) else { return };
    let run = Arc::new(llm::Run::default());
    let timer = run.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(4));
        timer.cancel();
    });
    let started = Instant::now();
    let Ok(tidy) = brain.stream(&prompt, raw, &run, &mut |_| {}) else { return };
    let tidy = tidy.trim();
    if started.elapsed() > Duration::from_secs(4) || tidy.is_empty() || tidy == raw.trim() || desktop::front_app().as_deref() != Some(front.as_str()) {
        return;
    }
    log::info!("tone: tidied a dictation in {} ms", started.elapsed().as_millis());
    dictate::replace_last(app, raw, tidy);
}

/// "12:03" or "1:02:03" into the meeting.
fn ms_clock(ms: i64) -> String {
    let s = ms.max(0) / 1000;
    if s >= 3600 { format!("{}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60) } else { format!("{}:{:02}", s / 60, s % 60) }
}

fn run_summary(app: &AppHandle, id: i64) -> Result<String, String> {
    let state = app.state::<AppState>();
    let emit = |e: StreamEvent| {
        let _ = app.emit("summary", e);
    };
    let result = (|| {
        let (m, lines) = state.db()?.meeting(id)?;
        if lines.is_empty() && m.notes.trim().is_empty() {
            return Err("There's nothing to summarize yet.".to_string());
        }
        let (brain, by) = brain(app)?;
        let started = Instant::now();
        let attendees: Vec<String> = m
            .event
            .as_deref()
            .and_then(|e| serde_json::from_str::<calendar::Event>(e).ok())
            .map(|e| e.attendees.into_iter().map(|p| p.name).collect())
            .unwrap_or_default();
        // A meeting too long for the notes model's context is read in parts first, as Yogurt does
        // (#57): each part summed up, then the notes written from those. Online AIs read it whole.
        let fit = match &brain {
            llm::Brain::Server { .. } => state.llm.get().map_or(32_768, |l| l.ctx()),
            _ => u32::MAX,
        };
        let max_words = if fit == u32::MAX { usize::MAX } else { llm::words_for(fit) };
        let words: usize = lines.iter().filter(|l| !l.hidden).map(|l| l.text.split_whitespace().count()).sum();
        let request = if words <= max_words {
            llm::summary_request(&m.title, &attendees, &m.notes, &lines)
        } else {
            let parts = llm::parts(&lines, max_words);
            let mut digest = String::new();
            for (n, part) in parts.iter().enumerate() {
                let text = brain.stream(llm::PART_PROMPT, &format!("Part {} of {} of \"{}\":\n{}", n + 1, parts.len(), m.title, llm::transcript(part)), &llm::Run::default(), &mut |_| {})?;
                digest += &format!("Part {} ({}):\n{}\n\n", n + 1, ms_clock(part[0].start_ms), text.trim());
            }
            log::info!("meeting {id}: {words} words read in {} parts", parts.len());
            let people = if attendees.is_empty() { String::new() } else { format!("\nAttendees: {}", attendees.join(", ")) };
            let notes = if m.notes.trim().is_empty() { "(none)" } else { m.notes.trim() };
            format!("Meeting: {}{people}\n\nMy notes:\n{notes}\n\nThe meeting was long, so here it is in parts, each already summed up, in order:\n\n{digest}", m.title)
        };
        let text = brain.stream(llm::SUMMARY_PROMPT, &request, &llm::Run::default(), &mut |t| {
            emit(StreamEvent { id, token: Some(t.to_string()), done: false, error: None });
        })?;
        if let Some(l) = state.llm.get() {
            l.touch();
        }
        log::info!("summary for meeting {id}: {} chars in {} ms", text.len(), started.elapsed().as_millis());
        state.db()?.set_summary(id, text.trim(), &by)?;
        Ok(text)
    })();
    match &result {
        Ok(_) => emit(StreamEvent { id, token: None, done: true, error: None }),
        Err(e) => emit(StreamEvent { id, token: None, done: true, error: Some(e.clone()) }),
    }
    result
}

/// P7.4: a summary of one meeting, streamed as `summary` events and saved.
#[tauri::command]
async fn summarize(app: AppHandle, id: i64) -> Result<String, String> {
    off_runtime(move || run_summary(&app, id)).await
}

/// Runs work that uses blocking HTTP (local AI servers) on Tokio's blocking pool. A blocking reqwest
/// client panics when it's dropped inside an async command.
async fn off_runtime<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())?
}

#[derive(Serialize, Clone)]
struct AskSources {
    excerpts: Vec<db::Excerpt>,
}

/// P7.5: answers from your meetings, citing the retrieved excerpts as [n].
#[tauri::command]
async fn ask(app: AppHandle, question: String) -> Result<String, String> {
    off_runtime(move || ask_now(&app, question)).await
}

fn ask_now(app: &AppHandle, question: String) -> Result<String, String> {
    let state = app.state::<AppState>();
    let app = app.clone();
    ai_choice(&app).ok_or("Pick an AI in Settings → AI.")?;
    let db = state.db()?;
    for id in db.unchunked()? {
        let (_, lines) = db.meeting(id)?;
        db.set_chunks(id, &llm::chunks(&lines))?;
    }
    let excerpts = db.top_chunks(&question, 12)?;
    if excerpts.is_empty() {
        return Err("I couldn't find anything about that in your meetings.".into());
    }
    let _ = app.emit("ask-sources", AskSources { excerpts: excerpts.clone() });
    let run = Arc::new(llm::Run::default());
    *state.ask_run.lock().unwrap() = Some(run.clone());
    let (brain, _) = brain(&app)?;
    let context = excerpts
        .iter()
        .map(|e| {
            let s = e.start_ms / 1000;
            format!("[{}] ({}, {:02}:{:02})\n{}", e.n, e.title, s / 60, s % 60, e.text)
        })
        .collect::<Vec<_>>()
        .join("\n\n");
    let user = format!("Question: {question}\n\nExcerpts:\n{context}");
    let emitter = app.clone();
    let answer = brain.stream(llm::ASK_PROMPT, &user, &run, &mut |t| {
        let _ = emitter.emit("ask-token", t.to_string());
    });
    state.ask_run.lock().unwrap().take();
    if let Some(l) = state.llm.get() {
        l.touch();
    }
    answer
}

/// Stop, or leaving the Ask page: kills the CLI or stops reading the stream (P9.3).
#[tauri::command]
fn stop_ask(state: State<'_, AppState>) {
    if let Some(run) = state.ask_run.lock().unwrap().take() {
        run.cancel();
    }
}

// ---------- Your AI (Phase 9) ----------

const OLLAMA: &str = "http://127.0.0.1:11434";
const LM_STUDIO: &str = "http://127.0.0.1:1234";

/// Every AI Settings → AI offers: id, name, the company an online one sends text to.
const AIS: [(&str, &str, Option<&str>); 5] = [
    ("own", "Bingsu's own model", None),
    ("claude", "Claude Code", Some("Anthropic")),
    ("codex", "Codex", Some("OpenAI")),
    ("lmstudio", "LM Studio", None),
    ("ollama", "Ollama", None),
];

fn ai_name(id: &str) -> &'static str {
    AIS.iter().find(|a| a.0 == id).map(|a| a.1).unwrap_or("Your AI")
}

fn ai_online(id: &str) -> bool {
    AIS.iter().any(|a| a.0 == id && a.2.is_some())
}

/// The chosen AI: the `ai` setting, or Bingsu's own model if it's downloaded (P9.2).
fn ai_choice(app: &AppHandle) -> Option<String> {
    setting::<String>(app, "ai").filter(|a| AIS.iter().any(|x| x.0 == a)).or_else(|| notes_model(app).ok().map(|_| "own".into()))
}

/// The chosen AI, ready to stream, and the name a summary says it was written by.
fn brain(app: &AppHandle) -> Result<(llm::Brain, String), String> {
    let id = ai_choice(app).ok_or("Pick an AI in Settings → AI.")?;
    let model: Option<String> = setting::<String>(app, "ai_model").map(|m| m.trim().to_string()).filter(|m| !m.is_empty());
    let name = ai_name(&id);
    match id.as_str() {
        "own" => {
            let (binary, gguf) = notes_model(app)?;
            let port = app.state::<AppState>().llm.get().ok_or("The notes engine isn't ready.")?.ensure(&binary, &gguf)?;
            let by = own_model_name(&gguf);
            Ok((llm::Brain::Server { base: format!("http://127.0.0.1:{port}"), model: None }, by))
        }
        "ollama" | "lmstudio" => {
            let base = if id == "ollama" { OLLAMA } else { LM_STUDIO };
            let listed = llm::server_models(base).ok_or_else(|| format!("{name} isn't running. Open it, then try again."))?;
            let pick = model.filter(|m| listed.contains(m)).or_else(|| listed.first().cloned()).ok_or_else(|| format!("{name} has no models yet. Add one in {name} first."))?;
            let by = format!("{pick} in {name}");
            Ok((llm::Brain::Server { base: base.into(), model: Some(pick) }, by))
        }
        cli => {
            let (path, _) = llm::cli(cli, false).ok_or_else(|| format!("{name} wasn't found. Install it, or pick another AI in Settings → AI."))?;
            let brain = if cli == "claude" { llm::Brain::Claude { path, model } } else { llm::Brain::Codex { path, model } };
            Ok((brain, name.into()))
        }
    }
}

/// "Gemma 4 E4B" for the chosen .gguf's catalog entry.
fn own_model_name(gguf: &std::path::Path) -> String {
    let id = gguf.parent().and_then(|d| d.file_name()).map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    catalog::find(&id).map(|e| e.name.clone()).unwrap_or(id)
}

#[derive(Serialize)]
struct AiOption {
    id: &'static str,
    name: &'static str,
    /// The company an online AI sends text to; None for AIs on this Mac.
    company: Option<&'static str>,
    found: bool,
    /// "Version 2.1.222", "3 models running", "Not found".
    detail: String,
    /// What LM Studio and Ollama have downloaded.
    models: Vec<String>,
}

#[derive(Serialize)]
struct AiState {
    choice: Option<String>,
    model: Option<String>,
    options: Vec<AiOption>,
}

/// Settings → AI: what Bingsu can find. `rescan` looks for Claude Code and Codex again.
#[tauri::command]
async fn ai_state(app: AppHandle, rescan: bool) -> Result<AiState, String> {
    off_runtime(move || ai_state_now(&app, rescan)).await
}

fn ai_state_now(app: &AppHandle, rescan: bool) -> Result<AiState, String> {
    let app = app.clone();
    let options = AIS
        .iter()
        .map(|&(id, name, company)| {
            let (found, detail, models) = match id {
                "own" => match notes_model(&app) {
                    Ok((_, gguf)) => (true, format!("{}, downloaded", own_model_name(&gguf)), vec![]),
                    Err(_) => (false, "Not downloaded".into(), vec![]),
                },
                "ollama" | "lmstudio" => match llm::server_models(if id == "ollama" { OLLAMA } else { LM_STUDIO }) {
                    Some(m) => (true, format!("{} {} running", m.len(), if m.len() == 1 { "model" } else { "models" }), m),
                    None => (false, "Not running".into(), vec![]),
                },
                cli => match llm::cli(cli, rescan) {
                    Some((_, v)) => (true, format!("Version {v}"), vec![]),
                    None => (false, "Not found".into(), vec![]),
                },
            };
            AiOption { id, name, company, found, detail, models }
        })
        .collect();
    Ok(AiState { choice: ai_choice(&app), model: setting(&app, "ai_model"), options })
}

#[tauri::command]
fn set_ai(app: AppHandle, id: String, model: Option<String>) -> Result<(), String> {
    if !AIS.iter().any(|a| a.0 == id) {
        return Err(format!("Bingsu doesn't know an AI called {id}."));
    }
    set_setting(&app, "ai", &id);
    set_setting(&app, "ai_model", model.map(|m| m.trim().to_string()).filter(|m| !m.is_empty()));
    log::info!("AI set to {id}");
    Ok(())
}

#[derive(Serialize)]
struct AppsState {
    on: bool,
    clients: Vec<String>,
    /// What AI apps run: this executable with --mcp.
    command: String,
}

/// Settings → AI apps (P9.6).
#[tauri::command]
fn mcp_state() -> AppsState {
    // An AppImage runs from a temporary mount; $APPIMAGE is the file AI apps can run again.
    let exe = std::env::var_os("APPIMAGE").map(PathBuf::from).or_else(|| std::env::current_exe().ok());
    let exe = exe.map(|p| p.to_string_lossy().to_string()).unwrap_or_else(|| "bingsu".into());
    AppsState { on: mcp::ON.load(Ordering::Relaxed), clients: mcp::clients(), command: format!("{exe} --mcp") }
}

#[tauri::command]
fn set_ai_apps(app: AppHandle, on: bool) {
    mcp::ON.store(on, Ordering::Relaxed);
    set_setting(&app, "ai_apps", on);
    log::info!("AI apps turned {}", if on { "on" } else { "off" });
}

// ---------- Dictate anywhere (Phase 4) ----------

#[tauri::command]
fn accessibility_status() -> bool {
    dictate::accessibility_trusted()
}

#[tauri::command]
fn hotkey(app: AppHandle) -> String {
    setting(&app, "hotkey").unwrap_or_else(|| dictate::DEFAULT_HOTKEY.into())
}

#[tauri::command]
fn set_hotkey(app: AppHandle, hotkey: String) -> Result<(), String> {
    dictate::set_hotkey(&app, &hotkey)
}

/// The "Show in the menu bar" switch (P4.1).
#[tauri::command]
fn set_tray_visible(app: AppHandle, visible: bool) -> Result<(), String> {
    set_setting(&app, "show_tray", visible);
    if let Some(tray) = app.tray_by_id("main") {
        tray.set_visible(visible).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
    use tauri_plugin_global_shortcut::ShortcutState;
    let app = tauri::Builder::default()
        // One Bingsu at a time: opening it again shows the window (P4.8).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| dictate::show_main(app)))
        .plugin(
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .targets([Target::new(TargetKind::Stdout), Target::new(TargetKind::LogDir { file_name: None })])
                .level(log::LevelFilter::Info)
                .timezone_strategy(TimezoneStrategy::UseLocal)
                .max_file_size(2_000_000)
                .rotation_strategy(RotationStrategy::KeepOne)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--background"])))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| dictate::on_hotkey(app, event.state() == ShortcutState::Pressed))
                .build(),
        )
        .on_window_event(|window, event| {
            // Closing the window hides it; Bingsu keeps listening for the hotkey (P4.1).
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
        })
        .manage(AppState::new())
        .setup(|app| {
            let handle = app.handle().clone();
            // The UI can't open stores itself (SECURITY.md S3), so settings.json is opened here,
            // before any page can ask for it.
            if let Err(e) = handle.store("settings.json") {
                log::error!("settings: {e}");
            }
            // The download worker, and resuming downloads left unfinished at the last quit.
            let models = models_dir(&handle)?;
            let state = app.state::<AppState>();
            let emitter = handle.clone();
            state.queue.start(models.clone(), move |p| {
                let _ = emitter.emit("download", p);
            });
            let _ = std::fs::remove_file(models.join("queue.json")); // replaced by the .partial files
            for (id, done) in downloads::unfinished(&models) {
                log::info!("resuming the download of {id} at {done} bytes");
                state.queue.enqueue(id, catalog::find(id).map_or(0, |e| e.bytes), done);
            }
            // Phase 7: the notes engine, stopped after 10 idle minutes.
            let _ = state.llm.set(llm::Llm::new(models.join("llama.pid"), llm::ctx_for(ram_gb())));
            let idle = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
                if let Some(l) = idle.state::<AppState>().llm.get() {
                    l.stop_if_idle();
                }
            });
            // Phase 10: audio past its keep date, at launch and every six hours (D28).
            let sweeper = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(20));
                sweep(&sweeper);
                std::thread::sleep(std::time::Duration::from_secs(6 * 3600));
            });
            // Call detection: which apps hold the microphone, read every few seconds (no network).
            let watcher = handle.clone();
            std::thread::spawn(move || watch_calls(&watcher));
            // P8.2: a calendar link is read once as Bingsu opens.
            if CALENDAR_LINK && calendar_on(&handle) {
                let opener = handle.clone();
                std::thread::spawn(move || cached_events(&opener, true));
            }
            // Phase 8: reminders, checked every minute (no network involved).
            let reminder = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(std::time::Duration::from_secs(60));
                remind(&reminder);
            });
            // Phase 6: meetings and notes storage.
            if let Err(e) = open_storage(&handle) {
                log::error!("storage: {e}");
            }
            // Phase 4: the menu-bar icon, the pill and the hotkey.
            dictate::create_tray(&handle)?;
            dictate::create_pill(&handle)?;
            let hotkey: String = setting(&handle, "hotkey").unwrap_or_else(|| dictate::DEFAULT_HOTKEY.into());
            if let Err(e) = dictate::register_hotkey(&handle, &hotkey) {
                log::warn!("{e}");
            }
            // The window starts hidden (tauri.conf.json), so opening at login or for an AI app's
            // question (`--background`) never flashes it (Yogurt #54); any other start shows it.
            if !std::env::args().any(|a| a == "--background")
                && let Some(w) = handle.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            load_models,
            use_model,
            models_state,
            download_model,
            pause_download,
            cancel_download,
            delete_model,
            network_hosts,
            devices,
            start_recording,
            check_sentences,
            stop_voice_check,
            test_models,
            speak,
            stop_speaking,
            save_speech,
            accessibility_status,
            hotkey,
            set_hotkey,
            set_tray_visible,
            update_model,
            diagnostics,
            notes_list,
            note_save,
            note_delete,
            search,
            start_meeting,
            active_meeting,
            pause_meeting,
            finish_meeting,
            call_state,
            account_name,
            meetings,
            meeting,
            rename_meeting,
            set_meeting_notes,
            trash_meeting,
            notes_trashed,
            note_restore,
            note_delete_forever,
            delete_meeting,
            export_meeting,
            storage_counts,
            delete_everything,
            llm_state,
            summarize,
            ask,
            stop_ask,
            start_note,
            stop_note,
            audio_paths,
            monitor,
            stop_monitor,
            mic_status,
            ask_accessibility,
            dictations_list,
            dictation_delete,
            dictation_to_note,
            ai_state,
            set_ai,
            mcp_state,
            set_ai_apps,
            calendar_state,
            calendar_connect,
            calendar_link,
            calendar_disconnect,
            calendar_select,
            calendar_events,
            folders,
            create_folder,
            rename_folder,
            set_folder_icon,
            move_folder,
            delete_folder,
            file_meeting,
            meeting_folders,
            folder_meetings,
            home_stats,
            bug_report,
            permissions
        ])
        .build(tauri::generate_context!())
        .expect("error while building Bingsu");
    app.run(|app, event| {
        // Clicking the Dock icon brings the hidden window back.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event {
            dictate::show_main(app);
        }
        // Never leave a llama-server running after Bingsu quits.
        if let tauri::RunEvent::Exit = event
            && let Some(l) = app.state::<AppState>().llm.get() {
                l.shutdown();
            }
    });
}
