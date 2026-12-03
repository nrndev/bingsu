//! Call detection, Yogurt's way (its `detect.ts`, MIT): which apps hold the microphone right now,
//! whether one of them is a call, and when the call is over. Bingsu only ever asks; it never records
//! a call by itself. Each OS says who holds the mic in its own way: Core Audio's process list on the
//! Mac (14.2 and later), the microphone privacy store on Windows, PulseAudio's source outputs on Linux.

use std::collections::HashSet;
use std::time::Duration;

pub struct CallApp {
    /// The app's key, and its bundle id on the Mac.
    pub id: &'static str,
    pub name: &'static str,
    /// Its process names on Windows (without `.exe`) and Linux, in lower case.
    pub exe: &'static [&'static str],
    /// Browsers count only with a sign of a call: a Meet, Teams or Zoom tab, or a meeting on the calendar.
    pub browser: bool,
}

const fn app(id: &'static str, name: &'static str, exe: &'static [&'static str]) -> CallApp {
    CallApp { id, name, exe, browser: false }
}
const fn web(id: &'static str, name: &'static str, exe: &'static [&'static str]) -> CallApp {
    CallApp { id, name, exe, browser: true }
}

pub const APPS: &[CallApp] = &[
    app("us.zoom.xos", "Zoom", &["zoom"]),
    app("com.microsoft.teams", "Teams", &["teams", "ms-teams", "msteams", "teams-for-linux"]),
    app("com.microsoft.teams2", "Teams", &[]),
    app("com.cisco.webexmeetingsapp", "Webex", &["webex", "ciscocollabhost", "webexmta", "atmgr"]),
    app("Cisco-Systems.Spark", "Webex", &[]),
    app("com.apple.FaceTime", "FaceTime", &[]),
    app("com.tinyspeck.slackmacgap", "Slack", &["slack"]),
    app("com.hnc.Discord", "Discord", &["discord"]),
    app("net.whatsapp.WhatsApp", "WhatsApp", &["whatsapp", "whatsappdesktop"]),
    web("com.google.Chrome", "Chrome", &["chrome", "google-chrome", "chromium", "chromium-browser"]),
    web("company.thebrowser.Browser", "Arc", &["arc"]),
    web("com.apple.Safari", "Safari", &[]),
    web("com.microsoft.edgemac", "Edge", &["msedge", "microsoft-edge"]),
    web("org.mozilla.firefox", "Firefox", &["firefox", "firefox-bin", "firefox-esr"]),
    web("com.brave.Browser", "Brave", &["brave", "brave-browser"]),
];

/// Processes that hold the mic for an app with another bundle id. They count only while that app runs
/// (WebKit's processes also serve Mail and every other web view).
const HELPERS: &[(&str, &str)] = &[
    ("us.zoom.CptHost", "us.zoom.xos"),
    ("com.apple.avconferenced", "com.apple.FaceTime"),
    ("org.mozilla.plugincontainer", "org.mozilla.firefox"),
    ("com.apple.WebKit.WebContent", "com.apple.Safari"),
    ("com.apple.WebKit.GPU", "com.apple.Safari"),
];

fn within(id: &str, of: &str) -> bool {
    id == of || id.strip_prefix(of).is_some_and(|rest| rest.starts_with('.'))
}

/// The call app a mic process belongs to, and whether it was reached through a helper (which then
/// needs its app to be running). Chrome's own helpers (`com.google.Chrome.helper…`) are the app itself.
/// On the Mac `bundle_id` is a bundle id; elsewhere it's a process name.
pub fn app_of(bundle_id: &str) -> Option<(&'static CallApp, bool)> {
    if !cfg!(target_os = "macos") {
        let exe = crate::desktop::exe_stem(bundle_id);
        return APPS.iter().find(|a| a.exe.contains(&exe.as_str())).map(|a| (a, false));
    }
    let (id, helper) = HELPERS.iter().find(|(h, _)| within(bundle_id, h)).map_or((bundle_id, false), |(_, owner)| (*owner, true));
    APPS.iter().find(|a| within(id, a.id)).map(|a| (a, helper))
}

/// A browser tab or window that looks like a call: Meet, Teams or Zoom as a word.
pub fn web_call(title: &str) -> bool {
    title.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| matches!(w, "meet" | "teams" | "zoom"))
}

/// One process on the mic: its bundle id (its process name off the Mac), and for a browser, a window title.
pub struct OnMic {
    pub bundle_id: String,
    pub title: Option<String>,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Prompt {
    /// One meeting, one key: the calendar event's, else the app's. A dismissed key isn't asked again.
    pub key: String,
    pub app: &'static str,
    #[serde(skip)]
    pub app_id: &'static str,
    pub title: Option<String>,
}

/// Should Bingsu offer to record now? A call app on the mic is the trigger; a calendar meeting alone waits
/// for the call. `event` is a meeting starting within 10 minutes (id, start, title); `running` says
/// whether an app is open.
pub fn decide(on_mic: &[OnMic], event: Option<(&str, i64, &str)>, asked: &HashSet<String>, running: &dyn Fn(&str) -> bool) -> Option<Prompt> {
    for m in on_mic {
        let Some((app, helper)) = app_of(&m.bundle_id) else { continue };
        if helper && !running(app.id) {
            continue;
        }
        if app.browser && event.is_none() && !m.title.as_deref().is_some_and(web_call) {
            continue;
        }
        let key = event.map_or_else(|| format!("app:{}", app.id), |(id, start, _)| format!("event:{id}:{start}"));
        if asked.contains(&key) {
            continue;
        }
        return Some(Prompt { key, app: app.name, app_id: app.id, title: event.map(|(_, _, t)| t.to_string()) });
    }
    None
}

/// How long the call app must be off the mic before a recording stops by itself (a new headset, a
/// moment of mute), and how long both sides must have been quiet. A calendar event ending never stops
/// a recording: meetings run over.
pub const GONE_GRACE: Duration = Duration::from_secs(4);
pub const QUIET: Duration = Duration::from_secs(60);

/// Should the recording stop by itself? Only one that saw its call app on the mic, once that app has let
/// go of it and both sides have been quiet for a minute (Yogurt #100: any recording, however started).
pub fn call_gone(seen: bool, off_mic: Duration, quiet: Duration) -> bool {
    seen && off_mic >= GONE_GRACE && quiet >= QUIET
}

/// The processes using audio input right now, as (pid, bundle id on the Mac, else process name).
/// None where the OS can't say: before macOS 14.2, or Linux without PulseAudio's `pactl`. Needs no
/// permission. Windows doesn't say which process, so its pids are 0.
pub fn on_mic() -> Option<Vec<(i32, String)>> {
    os::on_mic()
}

/// Is an app with this id open? Only helpers need asking, and only the Mac has them.
pub fn running(id: &str) -> bool {
    os::running(id)
}

/// A browser window that looks like a call: the Mac reads the browser's front window through
/// Accessibility; Windows and Linux read the titles of all its windows.
pub fn call_title(pid: i32, app: &CallApp) -> Option<String> {
    os::call_title(pid, app)
}

/// A Windows microphone-store key as a process name: `C:#…#Zoom.exe` → zoom, and a Store app's
/// `MSTeams_8wekyb3d8bbwe` → msteams.
#[cfg_attr(not(windows), allow(dead_code))]
fn consent_name(key: &str, packaged: bool) -> String {
    if packaged {
        key.split('_').next().unwrap_or(key).rsplit('.').next().unwrap_or(key).to_lowercase()
    } else {
        crate::desktop::exe_stem(&key.replace('#', "\\"))
    }
}

/// `pactl list source-outputs`: the apps recording, minus paused ones and Bingsu itself.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn source_outputs(text: &str, me: i32) -> Vec<(i32, String)> {
    let mut out = vec![];
    let (mut pid, mut binary, mut corked) = (0, None::<String>, false);
    for line in text.lines().map(str::trim).chain(std::iter::once("Source Output #end")) {
        if line.starts_with("Source Output #") {
            if let Some(b) = binary.take()
                && !corked
                && pid != me
            {
                out.push((pid, b));
            }
            (pid, corked) = (0, false);
        } else if line == "Corked: yes" {
            corked = true;
        } else if let Some((k, v)) = line.split_once(" = ") {
            let v = v.trim_matches('"');
            match k {
                "application.process.id" => pid = v.parse().unwrap_or(0),
                "application.process.binary" => binary = Some(v.to_lowercase()),
                _ => {}
            }
        }
    }
    out
}

#[cfg(target_os = "macos")]
mod os {
    use super::CallApp;
    use std::ffi::c_void;
    use std::ptr::NonNull;

    pub fn on_mic() -> Option<Vec<(i32, String)>> {
        use objc2_core_audio::*;
        let address = |selector| AudioObjectPropertyAddress { mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain };
        let system = kAudioObjectSystemObject as AudioObjectID;
        let mut list = address(kAudioHardwarePropertyProcessObjectList);
        let mut size = 0u32;
        // SAFETY: valid pointers to locals; Core Audio writes at most `size` bytes.
        let ok = unsafe { AudioObjectGetPropertyDataSize(system, NonNull::from(&mut list), 0, std::ptr::null(), NonNull::from(&mut size)) };
        if ok != 0 {
            return None;
        }
        let mut ids = vec![0 as AudioObjectID; size as usize / std::mem::size_of::<AudioObjectID>()];
        if !ids.is_empty() {
            let ok = unsafe { AudioObjectGetPropertyData(system, NonNull::from(&mut list), 0, std::ptr::null(), NonNull::from(&mut size), NonNull::new(ids.as_mut_ptr().cast::<c_void>())?) };
            if ok != 0 {
                return None;
            }
            ids.truncate(size as usize / std::mem::size_of::<AudioObjectID>());
        }
        let me = std::process::id() as i32;
        let uint = |obj, selector| -> u32 {
            let (mut a, mut v, mut n) = (address(selector), 0u32, 4u32);
            let _ = unsafe { AudioObjectGetPropertyData(obj, NonNull::from(&mut a), 0, std::ptr::null(), NonNull::from(&mut n), NonNull::from(&mut v).cast()) };
            v
        };
        Some(
            ids.into_iter()
                .filter(|&obj| uint(obj, kAudioProcessPropertyIsRunningInput) != 0)
                .map(|obj| (uint(obj, kAudioProcessPropertyPID) as i32, bundle_id(obj)))
                .filter(|(pid, _)| *pid != me)
                .collect(),
        )
    }

    fn bundle_id(obj: objc2_core_audio::AudioObjectID) -> String {
        use objc2_core_audio::*;
        use objc2_core_foundation::{CFRetained, CFString};
        let mut a = AudioObjectPropertyAddress { mSelector: kAudioProcessPropertyBundleID, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain };
        let mut s: *const CFString = std::ptr::null();
        let mut n = std::mem::size_of::<*const CFString>() as u32;
        // SAFETY: the property is a CFStringRef the caller owns (+1), taken over by CFRetained below.
        let ok = unsafe { AudioObjectGetPropertyData(obj, NonNull::from(&mut a), 0, std::ptr::null(), NonNull::from(&mut n), NonNull::from(&mut s).cast()) };
        match NonNull::new(s.cast_mut()) {
            Some(p) if ok == 0 => unsafe { CFRetained::from_raw(p) }.to_string(),
            _ => String::new(),
        }
    }

    /// `lsappinfo` needs no permission and never launches anything.
    pub fn running(bundle_id: &str) -> bool {
        std::process::Command::new("/usr/bin/lsappinfo")
            .args(["find", &format!("bundleid={bundle_id}")])
            .output()
            .is_ok_and(|o| !String::from_utf8_lossy(&o.stdout).trim().is_empty())
    }

    #[link(name = "ApplicationServices", kind = "framework")]
    unsafe extern "C" {
        fn AXUIElementCreateApplication(pid: i32) -> *const c_void;
        fn AXUIElementCopyAttributeValue(element: *const c_void, attribute: *const c_void, value: *mut *const c_void) -> i32;
        fn AXUIElementSetMessagingTimeout(element: *const c_void, seconds: f32) -> i32;
    }

    /// A browser's front window title through Accessibility, which Bingsu already has for typing. Only
    /// read, never changed; nothing when Accessibility is off.
    pub fn call_title(pid: i32, _app: &CallApp) -> Option<String> {
        use objc2_core_foundation::{CFRetained, CFString, CFType};
        if !crate::dictate::accessibility_trusted() {
            return None;
        }
        let copy = |el: *const c_void, name: &str| -> Option<CFRetained<CFType>> {
            let attr = CFString::from_str(name);
            let mut out: *const c_void = std::ptr::null();
            // SAFETY: `el` is a live AXUIElement; the copied value is +1 and owned by CFRetained.
            let err = unsafe { AXUIElementCopyAttributeValue(el, (&*attr as *const CFString).cast(), &mut out) };
            (err == 0).then(|| NonNull::new(out.cast_mut().cast::<CFType>())).flatten().map(|p| unsafe { CFRetained::from_raw(p) })
        };
        let root = NonNull::new(unsafe { AXUIElementCreateApplication(pid) }.cast_mut().cast::<CFType>())?;
        let root = unsafe { CFRetained::from_raw(root) };
        unsafe { AXUIElementSetMessagingTimeout((&*root as *const CFType).cast(), 0.2) };
        let window = copy((&*root as *const CFType).cast(), "AXFocusedWindow")?;
        let title = copy((&*window as *const CFType).cast(), "AXTitle")?;
        title.downcast_ref::<CFString>().map(|s| s.to_string())
    }
}

/// Windows keeps, per app, when it last started and stopped using the mic; a stop of 0 means "now".
#[cfg(windows)]
mod os {
    use super::{CallApp, consent_name, web_call};
    use winreg::RegKey;
    use winreg::enums::HKEY_CURRENT_USER;

    pub fn on_mic() -> Option<Vec<(i32, String)>> {
        let store = RegKey::predef(HKEY_CURRENT_USER).open_subkey(r"Software\Microsoft\Windows\CurrentVersion\CapabilityAccessManager\ConsentStore\microphone").ok()?;
        let live = |k: &RegKey| k.get_value::<u64, _>("LastUsedTimeStop").is_ok_and(|v| v == 0) && k.get_value::<u64, _>("LastUsedTimeStart").is_ok_and(|v| v > 0);
        let mut out = vec![];
        let mut scan = |store: &RegKey, packaged: bool| {
            for name in store.enum_keys().flatten().filter(|n| n != "NonPackaged") {
                if store.open_subkey(&name).is_ok_and(|k| live(&k)) {
                    out.push((0, consent_name(&name, packaged)));
                }
            }
        };
        scan(&store, true);
        if let Ok(desktop) = store.open_subkey("NonPackaged") {
            scan(&desktop, false);
        }
        out.retain(|(_, exe)| exe != "bingsu");
        Some(out)
    }

    pub fn running(_id: &str) -> bool {
        true
    }

    pub fn call_title(_pid: i32, app: &CallApp) -> Option<String> {
        crate::desktop::titles_of(app.exe).into_iter().find(|t| web_call(t))
    }
}

#[cfg(target_os = "linux")]
mod os {
    use super::{CallApp, source_outputs, web_call};

    pub fn on_mic() -> Option<Vec<(i32, String)>> {
        let out = std::process::Command::new("pactl").args(["list", "source-outputs"]).env("LC_ALL", "C").output().ok()?;
        out.status.success().then(|| source_outputs(&String::from_utf8_lossy(&out.stdout), std::process::id() as i32))
    }

    pub fn running(_id: &str) -> bool {
        true
    }

    pub fn call_title(_pid: i32, app: &CallApp) -> Option<String> {
        crate::desktop::titles_of(app.exe).into_iter().find(|t| web_call(t))
    }
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
mod os {
    pub fn on_mic() -> Option<Vec<(i32, String)>> {
        None
    }
    pub fn running(_id: &str) -> bool {
        true
    }
    pub fn call_title(_pid: i32, _app: &super::CallApp) -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mic(id: &str, title: Option<&str>) -> OnMic {
        OnMic { bundle_id: id.into(), title: title.map(String::from) }
    }

    /// The Mac's bundle id, or the process name elsewhere.
    fn id(mac: &'static str, other: &'static str) -> &'static str {
        if cfg!(target_os = "macos") { mac } else { other }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn call_apps_and_their_helpers() {
        assert_eq!(app_of("us.zoom.xos").map(|(a, h)| (a.name, h)), Some(("Zoom", false)));
        assert_eq!(app_of("us.zoom.CptHost").map(|(a, h)| (a.name, h)), Some(("Zoom", true)));
        assert_eq!(app_of("com.google.Chrome.helper.renderer").map(|(a, _)| a.name), Some("Chrome"));
        assert!(app_of("com.google.Chromecast").is_none(), "a prefix isn't the app");
        assert!(app_of("app.bingsu").is_none());
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn call_apps_by_process_name() {
        assert_eq!(app_of("Zoom.exe").map(|(a, h)| (a.name, h)), Some(("Zoom", false)));
        assert_eq!(app_of("msteams").map(|(a, _)| a.name), Some("Teams"));
        assert_eq!(app_of("teams-for-linux").map(|(a, _)| a.name), Some("Teams"));
        assert!(app_of("chrome").is_some_and(|(a, _)| a.browser));
        assert!(app_of("chromecast").is_none(), "a prefix isn't the app");
        assert!(app_of("bingsu").is_none());
    }

    #[test]
    fn windows_microphone_keys_name_their_process() {
        assert_eq!(consent_name("C:#Program Files#Zoom#bin#Zoom.exe", false), "zoom");
        assert_eq!(consent_name("MSTeams_8wekyb3d8bbwe", true), "msteams");
        assert_eq!(consent_name("5319275A.WhatsAppDesktop_cv1g1gvanyjgm", true), "whatsappdesktop");
    }

    #[test]
    fn pulseaudio_lists_who_records() {
        let text = "Source Output #12\n\tDriver: protocol-native.c\n\tCorked: no\n\tProperties:\n\t\tapplication.name = \"ZOOM VoiceEngine\"\n\t\tapplication.process.id = \"4242\"\n\t\tapplication.process.binary = \"zoom\"\n\
Source Output #13\n\tCorked: yes\n\tProperties:\n\t\tapplication.process.id = \"77\"\n\t\tapplication.process.binary = \"firefox\"\n\
Source Output #14\n\tCorked: no\n\tProperties:\n\t\tapplication.process.id = \"9\"\n\t\tapplication.process.binary = \"bingsu\"\n";
        assert_eq!(source_outputs(text, 9), vec![(4242, "zoom".to_string())], "paused streams and Bingsu itself don't count");
    }

    #[test]
    fn a_tab_looks_like_a_call() {        assert!(web_call("Meet - abc-defg-hij"));
        assert!(web_call("Weekly sync | Microsoft Teams"));
        assert!(!web_call("Meeting notes - Google Docs"), "meeting isn't meet");
        assert!(!web_call("YouTube"));
    }

    #[test]
    fn decides_like_yogurt() {
        let none = HashSet::new();
        let yes = |_: &str| true;
        let no = |_: &str| false;
        let (zoom, chrome) = (id("us.zoom.xos", "zoom"), id("com.google.Chrome", "chrome"));
        let p = decide(&[mic(zoom, None)], None, &none, &yes).unwrap();
        assert_eq!((p.key.as_str(), p.app), ("app:us.zoom.xos", "Zoom"), "the key is the same on every OS");
        assert!(decide(&[mic(chrome, Some("YouTube"))], None, &none, &yes).is_none(), "a browser needs a sign of a call");
        assert_eq!(decide(&[mic(chrome, Some("Meet - xyz"))], None, &none, &yes).map(|p| p.app), Some("Chrome"));
        let p = decide(&[mic(chrome, None)], Some(("e1", 900, "Weekly sync")), &none, &yes).unwrap();
        assert_eq!((p.key.as_str(), p.title.as_deref()), ("event:e1:900", Some("Weekly sync")));
        if cfg!(target_os = "macos") {
            assert!(decide(&[mic("com.apple.WebKit.WebContent", Some("Meet"))], None, &none, &no).is_none(), "a WebKit helper counts only while Safari runs");
        }
        let asked: HashSet<String> = ["app:us.zoom.xos".to_string()].into();
        assert!(decide(&[mic(zoom, None)], None, &asked, &yes).is_none(), "Not now holds for the call");
        assert!(decide(&[mic(id("com.apple.Music", "spotify"), None)], None, &none, &yes).is_none());
    }

    #[test]
    fn stops_only_after_the_call_and_a_quiet_minute() {
        let s = Duration::from_secs;
        assert!(call_gone(true, s(5), s(61)));
        assert!(!call_gone(true, s(5), s(30)), "still talking");
        assert!(!call_gone(true, s(2), s(120)), "a moment off the mic");
        assert!(!call_gone(false, s(600), s(600)), "never saw a call");
    }

    /// The real Core Audio list: works without any permission, and never lists Bingsu itself.
    #[cfg(target_os = "macos")]
    #[test]
    fn lists_the_processes_on_the_mic() {
        let list = on_mic().expect("macOS 14.2 or later");
        assert!(list.iter().all(|(pid, _)| *pid != std::process::id() as i32));
    }
}
