//! The private calendar link (P8.2, P8.3), for Windows and Linux: fetch the iCal feed you pasted,
//! then expand it into the same `Event`s the Mac's calendar helper gives. The link is a secret, so it
//! lives in the OS keychain and is never logged, written to a settings file or sent to the UI.
#![cfg_attr(target_os = "macos", allow(dead_code))]
use crate::calendar::{Event, Person};
use chrono::{TimeZone, Utc};
use icalendar::{Calendar, CalendarDateTime, Component, DatePerhapsTime, EventLike, EventStatus};
use std::collections::HashSet;
use std::io::Read;
use std::time::Duration;

const MAX_BYTES: u64 = 10 * 1024 * 1024;
pub const NOT_A_CALENDAR: &str = "That address isn't a calendar. Copy the iCal address, not the page's address.";

/// `webcal://` becomes `https://`; anything else that isn't https is refused.
pub fn normalize(link: &str) -> Result<reqwest::Url, String> {
    let link = link.trim();
    let link = match link.strip_prefix("webcal://") {
        Some(rest) => format!("https://{rest}"),
        None => link.to_string(),
    };
    let url = reqwest::Url::parse(&link).map_err(|_| "That isn't a web address. Copy the iCal address and paste it here.".to_string())?;
    if url.scheme() != "https" || url.host_str().is_none() {
        return Err("Bingsu only reads calendar addresses that start with https://.".into());
    }
    Ok(url)
}

/// Reads the feed: https only (redirects too), 20 s, at most 10 MB. Errors never include the address.
/// Runs on its own thread, so it's safe to call from async commands (reqwest's blocking client panics
/// inside a Tokio runtime).
pub fn fetch(url: &reqwest::Url) -> Result<String, String> {
    let url = url.clone();
    std::thread::spawn(move || fetch_now(&url)).join().unwrap_or_else(|_| Err("Couldn't read your calendar.".into()))
}

fn fetch_now(url: &reqwest::Url) -> Result<String, String> {
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.url().scheme() != "https" {
                attempt.error("calendar redirect away from https")
            } else if attempt.previous().len() > 5 {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("Bingsu/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| "Couldn't read your calendar.".to_string())?;
    let resp = client.get(url.clone()).send().map_err(|e| {
        if e.is_timeout() { "Your calendar didn't answer within 20 seconds. Try again in a moment." } else { "Couldn't reach your calendar. Check you're online, then try again." }.to_string()
    })?;
    let code = resp.status();
    if matches!(code.as_u16(), 401 | 403 | 404 | 410) {
        return Err("That address didn't work. Copy the iCal address again: it may have been reset.".into());
    }
    if !code.is_success() {
        return Err(format!("Your calendar's server said {}. Try again later.", code.as_u16()));
    }
    let mut body = vec![];
    resp.take(MAX_BYTES + 1).read_to_end(&mut body).map_err(|_| "Couldn't read your calendar. Try again in a moment.".to_string())?;
    if body.len() as u64 > MAX_BYTES {
        return Err("That calendar is larger than 10 MB, so Bingsu won't read it.".into());
    }
    let text = String::from_utf8_lossy(&body).into_owned();
    if !text.trim_start_matches('\u{feff}').trim_start().starts_with("BEGIN:VCALENDAR") {
        return Err(NOT_A_CALENDAR.into());
    }
    Ok(text)
}

#[cfg(not(target_os = "macos"))]
mod keychain {
    const SERVICE: &str = "app.bingsu";
    const ACCOUNT: &str = "calendar-link";

    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, ACCOUNT).map_err(|_| "This computer has no keychain Bingsu can use, so it can't keep the address safe.".to_string())
    }
    pub fn link() -> Option<String> {
        entry().ok()?.get_password().ok()
    }
    pub fn save(link: &str) -> Result<(), String> {
        entry()?.set_password(link).map_err(|_| "Couldn't save the address in this computer's keychain.".to_string())
    }
    pub fn forget() {
        if let Ok(e) = entry() {
            let _ = e.delete_credential();
        }
    }
}
#[cfg(not(target_os = "macos"))]
pub use keychain::{forget, link, save};

/// Everything between `from` and `to` (ms): repeating events expanded, moved and cancelled occurrences
/// applied. All-day, cancelled and declined events are left out, and so are you, from attendee lists.
/// "You" is the calendar's name when it's an email address, as in Google's feeds.
pub fn events(text: &str, from: i64, to: i64) -> Result<Vec<Event>, String> {
    let cal: Calendar = fix_time_zones(text).parse().map_err(|_| NOT_A_CALENDAR.to_string())?;
    let name = cal.get_name().unwrap_or("Calendar").to_string();
    let me = name.contains('@').then(|| name.to_lowercase());
    let mut moved: HashSet<(String, i64)> = HashSet::new();
    let mut out = vec![];
    let (mut series, mut once) = (vec![], vec![]);
    for e in cal.events() {
        let Some(uid) = e.get_uid() else { continue };
        match e.get_recurrence_id().as_ref().and_then(ms) {
            Some(rid) => {
                moved.insert((uid.to_string(), rid));
                once.push(e);
            }
            None if e.get_recurrence_id().is_none() => series.push(e),
            None => {} // an all-day occurrence's override
        }
    }
    let base = |e: &icalendar::Event| -> Option<Event> {
        if e.get_status() == Some(EventStatus::Cancelled) {
            return None;
        }
        let mut attendees = vec![];
        for a in e.get_attendees() {
            let email = a.cal_address.trim_start_matches("mailto:").trim_start_matches("MAILTO:").to_string();
            if me.as_deref() == Some(email.to_lowercase().as_str()) {
                if a.part_stat == Some(icalendar::PartStat::Declined) {
                    return None;
                }
                continue;
            }
            if matches!(a.cutype, Some(icalendar::CUType::Resource | icalendar::CUType::Room)) {
                continue;
            }
            let name = a.cn.filter(|n| !n.trim().is_empty() && *n != email).unwrap_or_else(|| email.split('@').next().unwrap_or("").to_string());
            attendees.push(Person { name, email });
        }
        Some(Event { id: e.get_uid()?.to_string(), title: e.get_summary().unwrap_or("Untitled").trim().to_string(), calendar: name.clone(), attendees, ..Default::default() })
    };
    for e in series {
        let (Some(start), Some(template)) = (e.get_start().as_ref().and_then(ms), base(e)) else { continue }; // all-day or cancelled
        // ponytail: DURATION-only events count as an hour; Google and Outlook both write DTEND.
        let length = e.get_end().as_ref().and_then(ms).map_or(3_600_000, |end| (end - start).max(0));
        let Ok(set) = e.get_recurrence() else {
            log::warn!("calendar: skipped a repeating event Bingsu couldn't read");
            continue;
        };
        let (after, before) = (rrule_time(from - length), rrule_time(to));
        for at in set.after(after).before(before).all(2000).dates {
            let start = at.timestamp_millis();
            if moved.contains(&(template.id.clone(), start)) {
                continue;
            }
            out.push(Event { start, end: start + length, ..template.clone() });
        }
    }
    for e in once {
        let (Some(start), Some(template)) = (e.get_start().as_ref().and_then(ms), base(e)) else { continue };
        let end = e.get_end().as_ref().and_then(ms).unwrap_or(start + 3_600_000);
        if end > from && start < to {
            out.push(Event { start, end, ..template });
        }
    }
    out.sort_by_key(|e| e.start);
    out.dedup_by(|a, b| a.id == b.id && a.start == b.start && a.end == b.end);
    Ok(out)
}

fn rrule_time(ms: i64) -> chrono::DateTime<icalendar::Tz> {
    icalendar::Tz::UTC.from_utc_datetime(&Utc.timestamp_millis_opt(ms).single().unwrap_or_default().naive_utc())
}

/// A date-time in ms since 1970; None for all-day dates. Floating times are this computer's time.
fn ms(d: &DatePerhapsTime) -> Option<i64> {
    match d {
        DatePerhapsTime::Date(_) => None,
        DatePerhapsTime::DateTime(CalendarDateTime::Utc(t)) => Some(t.timestamp_millis()),
        DatePerhapsTime::DateTime(CalendarDateTime::WithTimezone { date_time, tzid }) => {
            let tz: chrono_tz::Tz = tzid.parse().ok()?;
            Some(tz.from_local_datetime(date_time).earliest()?.timestamp_millis())
        }
        DatePerhapsTime::DateTime(CalendarDateTime::Floating(t)) => Some(chrono::Local.from_local_datetime(t).earliest()?.timestamp_millis()),
    }
}

/// Unfolds the feed's lines, and rewrites every `TZID=` the time-zone database doesn't know: Windows
/// names ("Pacific Standard Time", from Outlook) become IANA ones, and unknown names are dropped, so
/// the time reads as this computer's.
fn fix_time_zones(text: &str) -> String {
    let unfolded = text.replace("\r\n ", "").replace("\r\n\t", "").replace("\n ", "").replace("\n\t", "");
    let mut out = String::with_capacity(unfolded.len());
    for line in unfolded.lines() {
        out.push_str(&fix_line(line));
        out.push_str("\r\n");
    }
    out
}

fn fix_line(line: &str) -> String {
    if line.starts_with("RRULE:") {
        return fix_until(line);
    }
    let Some(at) = line.find(";TZID=") else { return line.to_string() };
    let rest = &line[at + 6..];
    let (raw, after) = match rest.strip_prefix('"') {
        Some(q) => match q.find('"') {
            Some(end) => (&q[..end], &q[end + 1..]),
            None => return line.to_string(),
        },
        None => match rest.find([';', ':']) {
            Some(end) => (&rest[..end], &rest[end..]),
            None => return line.to_string(),
        },
    };
    if raw.parse::<chrono_tz::Tz>().is_ok() && !raw.contains(' ') {
        return line.to_string();
    }
    match windows_zone(raw) {
        Some(iana) => format!("{};TZID={iana}{after}", &line[..at]),
        None => format!("{}{after}", &line[..at]),
    }
}

/// The rrule crate wants UNTIL in UTC when the start has a time zone; Outlook often writes a plain
/// date (`UNTIL=20261210`) or a local time. A date means the end of that day.
fn fix_until(line: &str) -> String {
    let Some(at) = line.find("UNTIL=") else { return line.to_string() };
    let value_at = at + 6;
    let end = line[value_at..].find(';').map_or(line.len(), |i| value_at + i);
    let value = &line[value_at..end];
    let fixed = match value.len() {
        8 => format!("{value}T235959Z"),
        15 => format!("{value}Z"),
        _ => return line.to_string(),
    };
    format!("{}{fixed}{}", &line[..value_at], &line[end..])
}

/// The Windows time-zone names people's meetings are most often in, from CLDR's windowsZones.
fn windows_zone(name: &str) -> Option<&'static str> {
    Some(match name.trim() {
        "UTC" | "Coordinated Universal Time" | "GMT" => "UTC",
        "Dateline Standard Time" => "Etc/GMT+12",
        "Hawaiian Standard Time" => "Pacific/Honolulu",
        "Alaskan Standard Time" => "America/Anchorage",
        "Pacific Standard Time" => "America/Los_Angeles",
        "US Mountain Standard Time" => "America/Phoenix",
        "Mountain Standard Time" => "America/Denver",
        "Central Standard Time" => "America/Chicago",
        "Central America Standard Time" => "America/Guatemala",
        "Canada Central Standard Time" => "America/Regina",
        "Central Standard Time (Mexico)" => "America/Mexico_City",
        "Eastern Standard Time" => "America/New_York",
        "US Eastern Standard Time" => "America/Indianapolis",
        "SA Pacific Standard Time" => "America/Bogota",
        "Atlantic Standard Time" => "America/Halifax",
        "Venezuela Standard Time" => "America/Caracas",
        "Newfoundland Standard Time" => "America/St_Johns",
        "E. South America Standard Time" => "America/Sao_Paulo",
        "Argentina Standard Time" => "America/Buenos_Aires",
        "Pacific SA Standard Time" => "America/Santiago",
        "GMT Standard Time" => "Europe/London",
        "Greenwich Standard Time" => "Atlantic/Reykjavik",
        "W. Europe Standard Time" => "Europe/Berlin",
        "Romance Standard Time" => "Europe/Paris",
        "Central Europe Standard Time" => "Europe/Budapest",
        "Central European Standard Time" => "Europe/Warsaw",
        "W. Central Africa Standard Time" => "Africa/Lagos",
        "GTB Standard Time" => "Europe/Bucharest",
        "FLE Standard Time" => "Europe/Kiev",
        "E. Europe Standard Time" => "Europe/Chisinau",
        "Israel Standard Time" => "Asia/Jerusalem",
        "Egypt Standard Time" => "Africa/Cairo",
        "South Africa Standard Time" => "Africa/Johannesburg",
        "Turkey Standard Time" => "Europe/Istanbul",
        "Russian Standard Time" => "Europe/Moscow",
        "Arab Standard Time" => "Asia/Riyadh",
        "E. Africa Standard Time" => "Africa/Nairobi",
        "Iran Standard Time" => "Asia/Tehran",
        "Arabian Standard Time" => "Asia/Dubai",
        "Afghanistan Standard Time" => "Asia/Kabul",
        "Pakistan Standard Time" => "Asia/Karachi",
        "India Standard Time" => "Asia/Kolkata",
        "Sri Lanka Standard Time" => "Asia/Colombo",
        "Nepal Standard Time" => "Asia/Katmandu",
        "Bangladesh Standard Time" => "Asia/Dhaka",
        "Myanmar Standard Time" => "Asia/Rangoon",
        "SE Asia Standard Time" => "Asia/Bangkok",
        "China Standard Time" => "Asia/Shanghai",
        "Singapore Standard Time" => "Asia/Singapore",
        "Taipei Standard Time" => "Asia/Taipei",
        "W. Australia Standard Time" => "Australia/Perth",
        "Tokyo Standard Time" => "Asia/Tokyo",
        "Korea Standard Time" => "Asia/Seoul",
        "Cen. Australia Standard Time" => "Australia/Adelaide",
        "AUS Central Standard Time" => "Australia/Darwin",
        "E. Australia Standard Time" => "Australia/Brisbane",
        "AUS Eastern Standard Time" => "Australia/Sydney",
        "Tasmania Standard Time" => "Australia/Hobart",
        "New Zealand Standard Time" => "Pacific/Auckland",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(s: &str) -> i64 {
        chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp_millis()
    }

    const FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:me@example.com\r\n\
BEGIN:VEVENT\r\nUID:standup\r\nSUMMARY:Standup\r\nDTSTART;TZID=Europe/Berlin:20261130T100000\r\nDTEND;TZID=Europe/Berlin:20261130T101500\r\n\
RRULE:FREQ=DAILY;COUNT=10\r\nEXDATE;TZID=Europe/Berlin:20261202T100000\r\n\
ATTENDEE;CN=Priya Shah;PARTSTAT=ACCEPTED:mailto:priya@example.com\r\nATTENDEE;CN=Me;PARTSTAT=ACCEPTED:mailto:me@example.com\r\n\
ATTENDEE;CUTYPE=ROOM;CN=Room 4:mailto:room4@example.com\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:standup\r\nRECURRENCE-ID;TZID=Europe/Berlin:20261203T100000\r\nSUMMARY:Standup (moved)\r\n\
DTSTART;TZID=Europe/Berlin:20261203T140000\r\nDTEND;TZID=Europe/Berlin:20261203T141500\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:standup\r\nRECURRENCE-ID;TZID=Europe/Berlin:20261204T100000\r\nSTATUS:CANCELLED\r\n\
DTSTART;TZID=Europe/Berlin:20261204T100000\r\nDTEND;TZID=Europe/Berlin:20261204T101500\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:review\r\nSUMMARY:Design review\r\nDTSTART;TZID=Pacific Standard Time:20261203T090000\r\n\
DTEND;TZID=Pacific Standard Time:20261203T100000\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:holiday\r\nSUMMARY:Holiday\r\nDTSTART;VALUE=DATE:20261203\r\nDTEND;VALUE=DATE:20261204\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:no\r\nSUMMARY:Declined thing\r\nDTSTART:20261203T120000Z\r\nDTEND:20261203T130000Z\r\n\
ATTENDEE;PARTSTAT=DECLINED:mailto:ME@example.com\r\nEND:VEVENT\r\n\
BEGIN:VEVENT\r\nUID:weekly\r\nSUMMARY:A very long title that the feed folds onto a second li\r\n ne\r\n\
DTSTART;TZID=\"W. Europe Standard Time\":20250106T090000\r\nDTEND;TZID=\"W. Europe Standard Time\":20250106T093000\r\n\
RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20271231\r\nEND:VEVENT\r\n\
END:VCALENDAR\r\n";

    #[test]
    fn a_feed_expands_into_the_week() {
        let list = events(FEED, at("2026-12-01T00:00:00Z"), at("2026-12-08T00:00:00Z")).unwrap();
        let got: Vec<(&str, i64)> = list.iter().map(|e| (e.title.as_str(), e.start)).collect();
        assert_eq!(
            got,
            vec![
                ("Standup", at("2026-12-01T09:00:00Z")),
                // 2 Dec is an EXDATE; 3 Dec moved to 14:00 Berlin; 4 Dec cancelled.
                ("Standup (moved)", at("2026-12-03T13:00:00Z")),
                ("Design review", at("2026-12-03T17:00:00Z")),
                ("Standup", at("2026-12-05T09:00:00Z")),
                ("Standup", at("2026-12-06T09:00:00Z")),
                ("A very long title that the feed folds onto a second line", at("2026-12-07T08:00:00Z")),
                ("Standup", at("2026-12-07T09:00:00Z")),
            ]
        );
        let standup = &list[0];
        assert_eq!(standup.end - standup.start, 15 * 60_000);
        assert_eq!(standup.calendar, "me@example.com");
        // You and the room are left out.
        assert_eq!(standup.attendees, vec![Person { name: "Priya Shah".into(), email: "priya@example.com".into() }]);
    }

    #[test]
    fn links_are_https_only() {
        assert_eq!(normalize(" webcal://calendar.google.com/x/basic.ics ").unwrap().as_str(), "https://calendar.google.com/x/basic.ics");
        assert!(normalize("http://example.com/cal.ics").is_err());
        assert!(normalize("file:///etc/passwd").is_err());
        assert!(normalize("not a link").is_err());
    }

    #[test]
    fn time_zone_names_are_fixed() {
        assert_eq!(fix_line("DTSTART;TZID=India Standard Time:20261203T090000"), "DTSTART;TZID=Asia/Kolkata:20261203T090000");
        assert_eq!(fix_line("DTSTART;TZID=\"Tokyo Standard Time\";X=1:20261203T090000"), "DTSTART;TZID=Asia/Tokyo;X=1:20261203T090000");
        assert_eq!(fix_line("DTSTART;TZID=Europe/Paris:20261203T090000"), "DTSTART;TZID=Europe/Paris:20261203T090000");
        assert_eq!(fix_line("DTSTART;TZID=Somewhere Odd:20261203T090000"), "DTSTART:20261203T090000");
        assert_eq!(fix_line("RRULE:FREQ=DAILY;UNTIL=20261210;INTERVAL=1"), "RRULE:FREQ=DAILY;UNTIL=20261210T235959Z;INTERVAL=1");
        assert_eq!(fix_line("RRULE:FREQ=DAILY;UNTIL=20261210T100000"), "RRULE:FREQ=DAILY;UNTIL=20261210T100000Z");
        assert_eq!(fix_line("RRULE:FREQ=DAILY;UNTIL=20261210T100000Z"), "RRULE:FREQ=DAILY;UNTIL=20261210T100000Z");
    }

    #[test]
    fn a_page_is_not_a_calendar() {
        assert!(events("<html>nope</html>", 0, 1).map(|v| v.is_empty()).unwrap_or(true));
    }
}

