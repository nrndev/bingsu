//! Dictate anywhere (Phase 4): hold the hotkey in any app, speak, release, and the text lands at your
//! cursor. Also the tray (menu-bar) icon and the floating pill.
use crate::{AppState, set_setting, setting};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// ⌘B on the Mac, B for Bingsu (the user's choice, 2026-11-20). It takes Bold from other apps while
/// Bingsu runs; Settings → Dictation says so and lets you change it. Windows keeps Win+B for itself
/// (it focuses the tray), so Windows and Linux hold Ctrl+Shift+Space.
pub const DEFAULT_HOTKEY: &str = if cfg!(target_os = "macos") { "super+KeyB" } else { "ctrl+shift+Space" };
const PILL_W: f64 = 168.0;
const PILL_H: f64 = 44.0;
// Errors get room for the problem and its fix on two lines (review #38), and time to read them.
const PILL_MSG_W: f64 = 440.0;
const PILL_MSG_H: f64 = 80.0;
const PILL_ERROR_MS: u64 = 4000;

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Delivery {
    #[default]
    Paste,
    Type,
    Copy,
}

/// What the pill shows. Sent to the pill window as the `pill` event.
#[derive(Clone, Serialize)]
pub struct PillState {
    /// listening, writing, done, faint, error, hidden
    pub state: &'static str,
    pub level: f32,
    pub secs: f32,
    pub text: Option<String>,
}

// ---------- macOS Accessibility (P4.4) ----------

#[cfg(target_os = "macos")]
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
}

/// Whether Bingsu may send keystrokes to other apps. Always true off macOS.
pub fn accessibility_trusted() -> bool {
    #[cfg(target_os = "macos")]
    {
        unsafe { AXIsProcessTrusted() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

// ---------- Your words (P4.9) ----------

fn edit_distance(a: &str, b: &str) -> usize {
    let a: Vec<char> = a.chars().collect();
    let b: Vec<char> = b.chars().collect();
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            cur[j + 1] = (prev[j] + usize::from(ca != cb)).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// Respell (Yogurt's `respell`): a word of 5+ letters that's one edit away from one of your words
/// takes your spelling. Punctuation around the word is kept.
pub fn respell(text: &str, words: &[String]) -> String {
    if words.is_empty() {
        return text.to_string();
    }
    text.split(' ')
        .map(|token| {
            let start = token.find(|c: char| c.is_alphanumeric()).unwrap_or(token.len());
            let end = token.rfind(|c: char| c.is_alphanumeric()).map_or(start, |i| i + token[i..].chars().next().unwrap().len_utf8());
            let core = &token[start..end];
            if core.chars().count() < 5 {
                return token.to_string();
            }
            let lower = core.to_lowercase();
            match words.iter().find(|w| {
                let wl = w.to_lowercase();
                wl == lower || (w.chars().count() >= 5 && edit_distance(&wl, &lower) <= 1)
            }) {
                Some(w) => format!("{}{}{}", &token[..start], w, &token[end..]),
                None => token.to_string(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

// ---------- The pill (P4.7) ----------

pub fn create_pill(app: &AppHandle) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, "pill", WebviewUrl::App("index.html#pill".into()))
        .title("Bingsu pill")
        .inner_size(PILL_W, PILL_H)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .focusable(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .shadow(false)
        .visible(false)
        .build()?;
    Ok(())
}

fn place_pill(app: &AppHandle, w: f64, h: f64) {
    let Some(pill) = app.get_webview_window("pill") else { return };
    let _ = pill.set_size(tauri::LogicalSize::new(w, h));
    if let Ok(Some(monitor)) = pill.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size().to_logical::<f64>(scale);
        let pos = monitor.position().to_logical::<f64>(scale);
        let x = pos.x + (size.width - w) / 2.0;
        // Centred where the small pill sits, whatever its size.
        let y = pos.y + size.height - 96.0 - (PILL_H + h) / 2.0;
        let _ = pill.set_position(tauri::LogicalPosition::new(x, y));
    }
}

pub(crate) fn pill(app: &AppHandle, state: PillState) {
    match state.state {
        "listening" => tray_mood("listening"),
        "writing" => tray_mood("thinking"),
        "done" => tray_mood("giggle"),
        "faint" | "error" => tray_mood("idle"),
        // Hiding the pill ends listening, but doesn't cut a giggle or the thinking short.
        _ => end_listening(),
    }
    let visible = state.state != "hidden";
    let main_focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    let show_pill: bool = setting(app, "show_pill").unwrap_or(true);
    // Errors always show; the rest only when enabled and Bingsu's own window isn't in front.
    let wanted = visible && (state.state == "faint" || state.state == "error" || (show_pill && !main_focused));
    if let Some(w) = app.get_webview_window("pill") {
        if wanted {
            let (pw, ph) = if matches!(state.state, "faint" | "error") { (PILL_MSG_W, PILL_MSG_H) } else { (PILL_W, PILL_H) };
            place_pill(app, pw, ph);
            let _ = w.show();
            // Clicks pass through the pill. Set only once it's shown: on Linux, a hidden window
            // has no GDK window yet, and tao unwraps it (a crash at launch on Wayland).
            let _ = w.set_ignore_cursor_events(true);
        } else if !visible {
            let _ = w.hide();
        }
    }
    // Every window hears it: the pill shows it, and the first run coaches from it (P10.7).
    let _ = app.emit("pill", state);
}

fn hide_pill_after(app: &AppHandle, ms: u64) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        if !app.state::<AppState>().dictating.load(Ordering::Relaxed) {
            pill(&app, PillState { state: "hidden", level: 0.0, secs: 0.0, text: None });
        }
    });
}

// ---------- Push-to-talk (P4.2) ----------

pub fn on_hotkey(app: &AppHandle, pressed: bool) {
    let app = app.clone();
    // Opening the mic and transcribing take time; keep the event loop free.
    std::thread::spawn(move || if pressed { begin(&app) } else { end(&app) });
}

fn begin(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.dictating.swap(true, Ordering::SeqCst) {
        return;
    }
    let busy = if state.stt.read().unwrap().is_none() {
        Some("Pick a speech model first")
    } else if state.voice.lock().unwrap().is_some() {
        Some("Already recording a note")
    } else {
        None
    };
    if let Some(why) = busy {
        state.dictating.store(false, Ordering::SeqCst);
        pill(app, PillState { state: "error", level: 0.0, secs: 0.0, text: Some(why.into()) });
        hide_pill_after(app, PILL_ERROR_MS);
        return;
    }
    state.stop_playback();
    let started = Instant::now();
    let pill_app = app.clone();
    let on_level: Arc<dyn Fn(f32) + Send + Sync> = Arc::new(move |level| {
        pill(&pill_app, PillState { state: "listening", level, secs: started.elapsed().as_secs_f32(), text: None });
    });
    // No length limit (P10.1): speech is transcribed at each pause, and the audio is kept for History (P10.3).
    let id = format!("d{:x}", crate::now_ms());
    let front = crate::desktop::front_app();
    let rec = crate::data_dir(app).and_then(|d| crate::voicerec::start(id.clone(), d.join("dictations").join(&id), crate::voice_options(app, Arc::new(|_| {}), on_level)));
    match rec {
        Ok(r) => {
            *state.voice.lock().unwrap() = Some((r, front));
            pill(app, PillState { state: "listening", level: 0.0, secs: 0.0, text: None });
            tick_tray(app, started);
        }
        Err(e) => {
            state.dictating.store(false, Ordering::SeqCst);
            pill(app, PillState { state: "error", level: 0.0, secs: 0.0, text: Some(e) });
            hide_pill_after(app, PILL_ERROR_MS);
        }
    }
}

/// While dictating, the tray shows the timer next to the icon (macOS) or in its tooltip.
fn tick_tray(app: &AppHandle, started: Instant) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        while state.dictating.load(Ordering::Relaxed) {
            let low = state.voice.lock().unwrap().as_ref().is_some_and(|(r, _)| r.low_disk.load(Ordering::Relaxed));
            if low {
                end(&app);
                break;
            }
            let s = started.elapsed().as_secs();
            set_tray_status(&app, &format!("Recording · {}:{:02}", s / 60, s % 60), true);
            std::thread::sleep(Duration::from_millis(500));
        }
        set_tray_status(&app, "Ready", false);
    });
}

fn end(app: &AppHandle) {
    let state = app.state::<AppState>();
    if !state.dictating.load(Ordering::SeqCst) {
        return;
    }
    pill(app, PillState { state: "writing", level: 0.0, secs: 0.0, text: None });
    let result = transcribe(app, &state);
    state.dictating.store(false, Ordering::SeqCst);
    match result {
        Ok((text, front)) => {
            match deliver(app, &text) {
                Ok(note) => {
                    pill(app, PillState { state: "done", level: 0.0, secs: 0.0, text: note.clone() });
                    hide_pill_after(app, if note_needed(app) { 2200 } else { 500 });
                    // Your tone (P7.7): only when the words really landed in the app.
                    if note.is_none() {
                        let (app, text) = (app.clone(), text.clone());
                        std::thread::spawn(move || crate::retone(&app, &text, front));
                    }
                }
                Err(e) => {
                    pill(app, PillState { state: "error", level: 0.0, secs: 0.0, text: Some(e) });
                    hide_pill_after(app, PILL_ERROR_MS);
                }
            }
        }
        Err(e) => {
            let faint = e == crate::NOTHING_HEARD;
            pill(app, PillState { state: if faint { "faint" } else { "error" }, level: 0.0, secs: 0.0, text: Some(e) });
            hide_pill_after(app, PILL_ERROR_MS);
        }
    }
}

fn note_needed(app: &AppHandle) -> bool {
    let delivery: Delivery = setting(app, "delivery").unwrap_or_default();
    delivery == Delivery::Copy || !accessibility_trusted()
}

fn transcribe(app: &AppHandle, state: &AppState) -> Result<(String, Option<String>), String> {
    let (rec, front) = state.voice.lock().unwrap().take().ok_or("Not recording.")?;
    let dir = rec.dir.clone();
    let done = rec.finish()?;
    crate::check_heard(state, &done.text, done.audio_secs).inspect_err(|_| {
        let _ = std::fs::remove_dir_all(&dir);
    })?;
    log::info!("dictation: {:.1} s, finished in {} ms", done.audio_secs, done.process_ms);
    // History (P10.3): kept for 30 days by default; "Don't keep" (0) keeps nothing.
    // Home's tally (numbers only) counts every dictation, kept in History or not (v1.8).
    let keep: i64 = setting(app, "keep_dictations").unwrap_or(30);
    if keep == 0 {
        let _ = std::fs::remove_dir_all(&dir);
    }
    if let Ok(db) = state.db() {
        let entry = crate::db::Dictation { id: done.id, text: done.text.clone(), app: front.clone(), created_at: crate::now_ms(), audio_secs: done.audio_secs, has_audio: true };
        let saved = if keep == 0 { db.add_activity(entry.created_at, "dictation", entry.app.as_deref(), &entry.text, entry.audio_secs.into()) } else { db.add_dictation(&entry) };
        if let Err(e) = saved {
            log::warn!("history: {e}");
        }
        if keep != 0 {
            let _ = app.emit("history-changed", ());
        }
        let _ = app.emit("activity-changed", ());
    }
    Ok((done.text, front))
}

// ---------- Getting the text into the focused app (P4.3) ----------

/// Returns a note for the pill when the text was only copied.
fn deliver(app: &AppHandle, text: &str) -> Result<Option<String>, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    let delivery: Delivery = setting(app, "delivery").unwrap_or_default();
    let clipboard = app.clipboard();
    if delivery == Delivery::Copy {
        clipboard.write_text(text).map_err(|e| e.to_string())?;
        return Ok(Some(if cfg!(target_os = "macos") { "Copied. Paste with ⌘V" } else { "Copied. Paste with Ctrl+V" }.into()));
    }
    if !accessibility_trusted() {
        clipboard.write_text(text).map_err(|e| e.to_string())?;
        // If Settings is open, it turns to Dictation, where the fix is.
        let _ = app.emit_to("main", "settings-tab", "dictation");
        return Ok(Some("Copied. Allow Accessibility to paste".into()));
    }
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    // Let go of the hotkey's modifiers before typing, and ignore the physical keyboard's state.
    std::thread::sleep(Duration::from_millis(120));
    let mut enigo = Enigo::new(&Settings { open_prompt_to_get_permissions: false, independent_of_keyboard_state: true, ..Default::default() })
        .map_err(|e| format!("Couldn't type into the app: {e}"))?;
    match delivery {
        Delivery::Type => enigo.text(text).map_err(|e| e.to_string())?,
        _ => {
            let previous = clipboard.read_text().ok();
            clipboard.write_text(text).map_err(|e| e.to_string())?;
            std::thread::sleep(Duration::from_millis(30));
            let modifier = if cfg!(target_os = "macos") { Key::Meta } else { Key::Control };
            enigo.key(modifier, Direction::Press).map_err(|e| e.to_string())?;
            enigo.key(Key::Unicode('v'), Direction::Click).map_err(|e| e.to_string())?;
            enigo.key(modifier, Direction::Release).map_err(|e| e.to_string())?;
            // Give the app time to read the clipboard, then put the old one back.
            std::thread::sleep(Duration::from_millis(150));
            if let Some(old) = previous {
                let _ = clipboard.write_text(old);
            }
        }
    }
    Ok(None)
}

/// Your tone (P7.7): select the text just put in (one Shift-Left per character, so it never reaches
/// past it) and put the tidied version over it, the same way it arrived. ⌘Z brings the first one back.
pub(crate) fn replace_last(app: &AppHandle, raw: &str, tidy: &str) {
    use enigo::{Direction, Enigo, Key, Keyboard, Settings};
    let Ok(mut enigo) = Enigo::new(&Settings { open_prompt_to_get_permissions: false, independent_of_keyboard_state: true, ..Default::default() }) else { return };
    let _ = enigo.key(Key::Shift, Direction::Press);
    for _ in 0..raw.chars().count() {
        let _ = enigo.key(Key::LeftArrow, Direction::Click);
    }
    let _ = enigo.key(Key::Shift, Direction::Release);
    if let Err(e) = deliver(app, tidy) {
        log::warn!("tone: {e}");
    }
}

// ---------- Hotkey registration ----------

pub fn register_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let gs = app.global_shortcut();
    let _ = gs.unregister_all();
    gs.register(hotkey).map_err(|e| format!("Couldn't use {hotkey} as the hotkey: {e}"))?;
    log::info!("hotkey: {hotkey}");
    Ok(())
}

pub fn set_hotkey(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    let old: String = setting(app, "hotkey").unwrap_or_else(|| DEFAULT_HOTKEY.into());
    if let Err(e) = register_hotkey(app, hotkey) {
        let _ = register_hotkey(app, &old);
        return Err(e);
    }
    set_setting(app, "hotkey", hotkey);
    Ok(())
}

// ---------- Tray (P4.1) ----------

pub fn create_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let status = MenuItem::with_id(app, "status", "Ready", false, None::<&str>)?;
    let next = MenuItem::with_id(app, "next", "No meetings coming up", false, None::<&str>)?;
    let open = MenuItem::with_id(app, "open", "Open Bingsu", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings…", true, Some("CmdOrCtrl+,"))?;
    let quit = MenuItem::with_id(app, "quit", "Quit Bingsu", true, Some("CmdOrCtrl+Q"))?;
    let menu = Menu::with_items(app, &[&status, &next, &PredefinedMenuItem::separator(app)?, &open, &settings, &PredefinedMenuItem::separator(app)?, &quit])?;
    let tray = TrayIconBuilder::with_id("main")
        .icon_templated(tray_image(tauri::include_image!("icons/tray-template.png")))
        .tooltip("Bingsu")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "settings" => crate::open_settings_window(app, None),
            "quit" => app.exit(0),
            // Record the next calendar event: only ever on your click (principle 8).
            "next" => {
                show_main(app);
                // The event the item names, not one worked out again on the page (Yogurt #34).
                let event = app.try_state::<TrayNext>().and_then(|t| t.1.lock().unwrap().clone());
                let _ = app.emit_to("main", "record-next-event", event);
            }
            _ => {}
        })
        .build(app)?;
    animate_tray(tray.clone());
    let visible: bool = setting(app, "show_tray").unwrap_or(true);
    let _ = tray.set_visible(visible);
    app.manage(TrayStatus(status));
    app.manage(TrayNext(next, Default::default()));
    Ok(tray)
}

pub struct TrayStatus(MenuItem<tauri::Wry>);
pub struct TrayNext(MenuItem<tauri::Wry>, std::sync::Mutex<Option<crate::calendar::Event>>);

// ---------- The menu-bar face (P10.4) ----------

/// The mood and the frame it's on. Still when idle; frames while listening or thinking; one giggle on save.
static TRAY_MOOD: std::sync::Mutex<(&str, usize)> = std::sync::Mutex::new(("idle", 0));

pub(crate) fn tray_mood(mood: &'static str) {
    let mut m = TRAY_MOOD.lock().unwrap();
    if m.0 != mood {
        *m = (mood, 0);
    }
}

fn end_listening() {
    let mut m = TRAY_MOOD.lock().unwrap();
    if m.0 == "listening" {
        *m = ("idle", 0);
    }
}

/// Swaps the menu-bar frames from `icons/tray/` about four times a second, only while something moves.
/// The Mac tints template icons to suit the menu bar. Windows and Linux show them as drawn, and black
/// vanishes on a dark taskbar, so there they're strawberry, which reads on light and dark alike.
fn tray_image(img: tauri::image::Image<'static>) -> tauri::image::Image<'static> {
    if cfg!(target_os = "macos") {
        return img;
    }
    let (w, h) = (img.width(), img.height());
    let mut rgba = img.rgba().to_vec();
    for px in rgba.as_chunks_mut::<4>().0 {
        px[..3].copy_from_slice(&[0xC9, 0x2A, 0x62]);
    }
    tauri::image::Image::new_owned(rgba, w, h)
}

fn animate_tray(tray: TrayIcon) {
    use tauri::include_image;
    let idle = [include_image!("icons/tray-template.png")];
    let listening = [include_image!("icons/tray/listening-1.png"), include_image!("icons/tray/listening-2.png")];
    let thinking = [include_image!("icons/tray/thinking-1.png"), include_image!("icons/tray/thinking-2.png"), include_image!("icons/tray/thinking-3.png")];
    let giggle = [
        include_image!("icons/tray/giggle-1.png"),
        include_image!("icons/tray/giggle-2.png"),
        include_image!("icons/tray/giggle-3.png"),
        include_image!("icons/tray/giggle-4.png"),
    ];
    std::thread::spawn(move || {
        let mut shown = ("idle", 0);
        loop {
            std::thread::sleep(Duration::from_millis(250));
            let (mood, i) = {
                let mut m = TRAY_MOOD.lock().unwrap();
                let now = *m;
                let len = match now.0 { "listening" => 2, "thinking" => 3, "giggle" => 4, _ => 1 };
                *m = if now.0 == "giggle" && now.1 + 1 == len { ("idle", 0) } else { (now.0, (now.1 + 1) % len) };
                now
            };
            if (mood, i) == shown {
                continue;
            }
            let frames: &[tauri::image::Image] = match mood { "listening" => &listening, "thinking" => &thinking, "giggle" => &giggle, _ => &idle };
            let _ = tray.set_icon_templated(Some(tray_image(frames[i % frames.len()].clone())));
            shown = (mood, i);
        }
    });
}

/// The tray's "Record: Design review · 10:30" item (P8.7); None disables it.
pub(crate) fn set_tray_next(app: &AppHandle, next: Option<(String, crate::calendar::Event)>) {
    if let Some(item) = app.try_state::<TrayNext>() {
        let _ = item.0.set_text(next.as_ref().map_or("No meetings coming up", |(label, _)| label.as_str()));
        let _ = item.0.set_enabled(next.is_some());
        *item.1.lock().unwrap() = next.map(|(_, e)| e);
    }
}

pub(crate) fn set_tray_status(app: &AppHandle, text: &str, recording: bool) {
    if let Some(item) = app.try_state::<TrayStatus>() {
        let _ = item.0.set_text(text);
    }
    if let Some(tray) = app.tray_by_id("main") {
        // macOS shows text beside the icon; elsewhere the tooltip carries it.
        #[cfg(target_os = "macos")]
        let _ = tray.set_title(if recording { Some(text.trim_start_matches("Recording · ")) } else { None });
        let _ = tray.set_tooltip(Some(if recording { text } else { "Bingsu" }));
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn respell_fixes_near_misses_only() {
        let words = vec!["Priya".to_string(), "sherpa-onnx".to_string(), "Bingsu".to_string()];
        assert_eq!(respell("Ask Priya about it.", &words), "Ask Priya about it.");
        assert_eq!(respell("Ask Preya about it.", &words), "Ask Priya about it.");
        assert_eq!(respell("I love bingso!", &words), "I love Bingsu!");
        assert_eq!(respell("The price is fine.", &words), "The price is fine."); // 2 edits from Priya
        assert_eq!(respell("Hi Pria", &words), "Hi Pria"); // under 5 letters: left alone
        assert_eq!(respell("anything", &[]), "anything");
    }

    #[test]
    fn edit_distance_works() {
        assert_eq!(edit_distance("kitten", "sitting"), 3);
        assert_eq!(edit_distance("priya", "preya"), 1);
        assert_eq!(edit_distance("", "abc"), 3);
    }

    #[test]
    fn delivery_defaults_to_paste() {
        assert_eq!(Delivery::default(), Delivery::Paste);
        let d: Delivery = serde_json::from_str("\"copy\"").unwrap();
        assert_eq!(d, Delivery::Copy);
    }
}
