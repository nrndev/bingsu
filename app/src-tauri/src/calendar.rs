//! Calendar (Phase 8): reads the Mac's calendars through the `bingsu-calendar` helper (EventKit),
//! never writes to them. One event type, and `nearby_event` for naming recordings.
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Person {
    pub name: String,
    pub email: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Event {
    pub id: String,
    pub title: String,
    /// Milliseconds since 1970.
    pub start: i64,
    pub end: i64,
    pub calendar: String,
    #[serde(default)]
    pub color: String,
    /// Everyone but you.
    #[serde(default)]
    pub attendees: Vec<Person>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CalendarInfo {
    pub id: String,
    pub title: String,
    pub color: String,
}

/// Runs the helper, giving up after 10 s (two minutes while macOS asks you for access), so a stuck
/// EventKit never blocks the reminders thread for good (Yogurt #79).
fn run(helper: &Path, args: &[&str]) -> Result<serde_json::Value, String> {
    use std::io::Read;
    let limit = std::time::Duration::from_secs(if args.first() == Some(&"request") { 120 } else { 10 });
    let mut child = Command::new(helper).args(args).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null()).spawn()
        .map_err(|e| format!("Couldn't read your calendar: {e}"))?;
    let mut stdout = child.stdout.take().ok_or("Couldn't read your calendar.")?;
    let reader = std::thread::spawn(move || { let mut buf = vec![]; let _ = stdout.read_to_end(&mut buf); buf });
    let started = std::time::Instant::now();
    while child.try_wait().map_err(|e| e.to_string())?.is_none() {
        if started.elapsed() > limit {
            let _ = child.kill();
            let _ = child.wait();
            return Err("Your calendar didn't answer. Try again in a moment.".into());
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let out = std::process::Output { status: child.wait().map_err(|e| e.to_string())?, stdout: reader.join().unwrap_or_default(), stderr: vec![] };
    let v: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|_| "Couldn't read your calendar.".to_string())?;
    if let Some(err) = v.get("error").and_then(|e| e.as_str()) {
        return Err(if err == "denied" || err == "notDetermined" || err == "restricted" { "Calendar access is off.".into() } else { format!("Couldn't read your calendar ({err}).") });
    }
    Ok(v)
}

/// authorized, denied, notDetermined or restricted.
pub fn status(helper: &Path) -> String {
    run(helper, &["status"]).ok().and_then(|v| v.get("status")?.as_str().map(String::from)).unwrap_or_else(|| "notDetermined".into())
}

/// Shows macOS's calendar prompt once (it's attributed to Bingsu, the helper's app).
pub fn request(helper: &Path) -> String {
    run(helper, &["request"]).ok().and_then(|v| v.get("status")?.as_str().map(String::from)).unwrap_or_else(|| "notDetermined".into())
}

pub fn calendars(helper: &Path) -> Result<Vec<CalendarInfo>, String> {
    serde_json::from_value(run(helper, &["calendars"])?).map_err(|e| e.to_string())
}

/// Events between two times (ms), from the chosen calendars (all when `ids` is empty), merged when
/// the same meeting is on several calendars (same id, start and end).
pub fn events(helper: &Path, from_ms: i64, to_ms: i64, ids: &[String]) -> Result<Vec<Event>, String> {
    let from = (from_ms / 1000).to_string();
    let to = (to_ms / 1000).to_string();
    let joined = ids.join(",");
    let mut args = vec!["events", from.as_str(), to.as_str()];
    if !ids.is_empty() {
        args.push(&joined);
    }
    let mut list: Vec<Event> = serde_json::from_value(run(helper, &args)?).map_err(|e| e.to_string())?;
    list.sort_by_key(|e| e.start);
    list.dedup_by(|a, b| a.id == b.id && a.start == b.start && a.end == b.end);
    Ok(list)
}

/// P8.4: the event a recording started now belongs to: one that started within 10 minutes either
/// side of now and isn't over. If two qualify, the closest start wins.
pub fn nearby_event(now: i64, events: &[Event]) -> Option<&Event> {
    const WINDOW: i64 = 10 * 60 * 1000;
    events
        .iter()
        .filter(|e| (e.start - now).abs() <= WINDOW && e.end > now)
        .min_by_key(|e| (e.start - now).abs())
}

/// The next event that hasn't started more than 10 minutes ago, for the tray.
/// Only events with other people in them: "Lunch" or "Focus time" is never offered for recording (Yogurt #34).
pub fn next_event(now: i64, events: &[Event]) -> Option<&Event> {
    events.iter().filter(|e| !e.attendees.is_empty() && e.start >= now - 10 * 60 * 1000 && e.end > now).min_by_key(|e| e.start)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ev(id: &str, start_min: i64, len_min: i64) -> Event {
        let attendees = vec![Person { name: "Priya".into(), email: "priya@example.com".into() }];
        Event { id: id.into(), title: id.into(), start: start_min * 60_000, end: (start_min + len_min) * 60_000, attendees, ..Default::default() }
    }

    #[test]
    fn nearby_picks_the_closest_start_within_ten_minutes() {
        let now = 100 * 60_000;
        let events = vec![ev("early", 88, 60), ev("close", 97, 30), ev("later", 108, 30), ev("over", 70, 25)];
        assert_eq!(nearby_event(now, &events).map(|e| e.id.as_str()), Some("close"));
        assert_eq!(nearby_event(now, &[ev("far", 130, 30)]), None);
        assert_eq!(nearby_event(now, &[ev("ended", 95, 4)]), None, "an event that's over doesn't qualify");
        assert_eq!(nearby_event(now, &[ev("soon", 109, 30)]).map(|e| e.id.as_str()), Some("soon"));
    }

    #[test]
    fn next_event_skips_finished_ones() {
        let now = 100 * 60_000;
        let events = vec![ev("done", 50, 30), ev("running", 95, 30), ev("tomorrow", 1500, 30)];
        assert_eq!(next_event(now, &events).map(|e| e.id.as_str()), Some("running"));
    }

    #[test]
    fn next_event_skips_events_with_no_one_else() {
        let now = 100 * 60_000;
        let mut solo = ev("lunch", 95, 30);
        solo.attendees.clear();
        let events = vec![solo, ev("call", 120, 30)];
        assert_eq!(next_event(now, &events).map(|e| e.id.as_str()), Some("call"));
    }

    /// Runs the real helper when it's built; never prompts (status only).
    #[test]
    fn helper_reports_a_status() {
        let helper = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/bingsu-calendar");
        if !helper.exists() {
            eprintln!("skipped: build the helper with npm run build:helpers");
            return;
        }
        let s = status(&helper);
        assert!(["authorized", "denied", "notDetermined", "restricted"].contains(&s.as_str()), "{s}");
    }
}
