//! Storage for meetings, transcript lines and notes (P6.2): one SQLite file with WAL, numbered
//! migrations, and an FTS5 index that search uses across notes and meetings.
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::Mutex;

pub struct Db(Mutex<Connection>);

const MIGRATIONS: &[&str] = &[
    // 1: meetings, lines, notes and the search index.
    "CREATE TABLE meetings (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        status TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        summary TEXT,
        trashed_at INTEGER
    );
    CREATE TABLE lines (
        id INTEGER PRIMARY KEY,
        meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        track TEXT NOT NULL,
        start_ms INTEGER NOT NULL,
        end_ms INTEGER NOT NULL,
        text TEXT NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX lines_meeting ON lines(meeting_id, start_ms);
    CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        stats TEXT
    );
    CREATE VIRTUAL TABLE search USING fts5(kind UNINDEXED, ref UNINDEXED, text, tokenize = 'unicode61');",
    // 2: transcript chunks for Ask (P7.5), with their own keyword index.
    "CREATE TABLE chunks (
        id INTEGER PRIMARY KEY,
        meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        start_ms INTEGER NOT NULL,
        text TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE chunk_search USING fts5(text, content = 'chunks', content_rowid = 'id', tokenize = 'porter unicode61');",
    // 3: the calendar event a meeting was recorded during (a JSON snapshot, P8.6), and people.
    "ALTER TABLE meetings ADD COLUMN event TEXT;
    CREATE TABLE people (email TEXT PRIMARY KEY, name TEXT NOT NULL);",
    // 4: which AI wrote the summary (P9.4).
    "ALTER TABLE meetings ADD COLUMN summary_by TEXT;",
    // 5: History, every hotkey dictation with its text and audio (P10.3).
    "CREATE TABLE dictations (
        id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        app TEXT,
        created_at INTEGER NOT NULL,
        audio_secs REAL NOT NULL DEFAULT 0,
        has_audio INTEGER NOT NULL DEFAULT 1
    );",
    // 6 (v1.8): folders of meetings, and Home's tally, numbers only, which History's keep-for never
    // touches. `backfill_activity` fills the tally once, right after this runs.
    "CREATE TABLE folders (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL COLLATE NOCASE UNIQUE,
        icon TEXT,
        position INTEGER NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE folder_meetings (
        folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
        meeting_id INTEGER NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (folder_id, meeting_id)
    );
    CREATE INDEX folder_meetings_meeting ON folder_meetings(meeting_id);
    CREATE TABLE activity (at INTEGER NOT NULL, kind TEXT NOT NULL, app TEXT, words INTEGER NOT NULL, secs REAL NOT NULL);
    CREATE INDEX activity_at ON activity(at);",
    // 7 (v1.9): a folder's color, one of Finder's tag colors; None is the default (D38).
    "ALTER TABLE folders ADD COLUMN color TEXT;",
    // 8 (v1.9): a deleted note waits in the Trash for 30 days, like a meeting.
    "ALTER TABLE notes ADD COLUMN trashed_at INTEGER;",
];
const ACTIVITY_MIGRATION: usize = 6;

/// A retrieved excerpt for Ask: what a citation pill opens. Never generated text.
#[derive(Clone, Debug, Serialize)]
pub struct Excerpt {
    pub n: usize,
    pub meeting_id: i64,
    pub title: String,
    pub started_at: i64,
    pub start_ms: i64,
    pub text: String,
}

const STOPWORDS: [&str; 40] = [
    "the", "and", "for", "are", "but", "not", "you", "all", "any", "can", "had", "her", "was", "one", "our", "out", "has", "have",
    "what", "when", "where", "who", "why", "how", "did", "does", "about", "with", "this", "that", "from", "they", "them", "were",
    "will", "would", "there", "their", "which", "into",
];

/// A question as an FTS5 OR-query of its meaningful words, so a question worded loosely still matches.
fn fts_any(q: &str) -> String {
    q.split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase())
        .filter(|w| w.len() >= 3 && !STOPWORDS.contains(&w.as_str()))
        .map(|w| format!("\"{w}\"*"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Meeting {
    pub id: i64,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub status: String,
    pub notes: String,
    pub summary: Option<String>,
    pub trashed_at: Option<i64>,
    /// The first few words, for the library list.
    pub preview: String,
    /// The calendar event it was recorded during, as a JSON snapshot (P8.6).
    pub event: Option<String>,
    /// Which AI wrote the summary, such as "Claude Code" (P9.4).
    #[serde(default)]
    pub summary_by: Option<String>,
    /// The folders it's in, in sidebar order (v1.8).
    #[serde(default)]
    pub folders: Vec<i64>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Folder {
    pub id: i64,
    pub name: String,
    /// A picker icon's name or one emoji; None is the plain folder.
    pub icon: Option<String>,
    /// One of `COLORS`; None is the default.
    #[serde(default)]
    pub color: Option<String>,
    pub position: i64,
    /// Meetings in it, not counting the Trash.
    pub count: i64,
}

/// Home (v1.8): one hotkey dictation or dictated note. Numbers only, never text.
#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct ActivityEvent {
    pub at: i64,
    pub words: i64,
    pub secs: f64,
    pub app: Option<String>,
    /// dictation or note
    pub kind: String,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct Totals {
    pub words: i64,
    pub secs: f64,
    pub count: i64,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct MeetingTotals {
    pub count: i64,
    pub total_ms: i64,
    pub me_ms: i64,
    pub them_ms: i64,
    pub starts: Vec<i64>,
}

#[derive(Clone, Debug, Serialize, PartialEq)]
pub struct HomeStats {
    pub events: Vec<ActivityEvent>,
    pub total: Totals,
    pub meetings: MeetingTotals,
}

const FOLDER_GONE: &str = "That folder is gone.";
const MEETING_GONE: &str = "That meeting is gone.";

/// A folder name as kept (v1.8). Rust is the authority; the UI checks too. Control characters and
/// the bidi embedding, override and isolate characters go, then the spaces around it.
pub fn folder_name(raw: &str) -> Result<String, String> {
    let kept: String = raw.chars().filter(|c| !c.is_control() && !matches!(c, '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')).collect();
    let name = kept.trim();
    if name.is_empty() {
        return Err("Give the folder a name.".into());
    }
    if name.chars().count() > 60 {
        return Err("Keep folder names to 60 characters or fewer.".into());
    }
    Ok(name.to_string())
}

/// The icons a folder can have: the same list as the UI's src/folderRules.ts PICKER, which a Node test
/// keeps in step. None of them stands for a page or feature elsewhere in Bingsu.
pub const PICKER: [&str; 24] = [
    "briefcase", "building-2", "handshake", "target", "rocket", "lightbulb", "megaphone", "chart-line",
    "scale", "gavel", "landmark", "graduation-cap", "book-open", "code", "palette", "pen-tool",
    "flask-conical", "globe", "plane", "coffee", "heart", "star", "flag", "bookmark",
];

/// Finder's tag colors (D38). None is the default, drawn like the other sidebar icons.
pub const COLORS: [&str; 7] = ["red", "orange", "yellow", "green", "blue", "purple", "grey"];

pub fn folder_color(color: Option<String>) -> Result<Option<String>, String> {
    match color {
        Some(c) if !COLORS.contains(&c.as_str()) => Err("That isn't a folder color Bingsu knows.".into()),
        c => Ok(c),
    }
}

/// None, one of the picker's icons, or one emoji from the picker's Unicode list (the UI sends one
/// grapheme). Keycaps start with ASCII (#, *, 0–9); everything else has no ASCII at all.
pub fn folder_icon(icon: Option<String>) -> Result<Option<String>, String> {
    let Some(i) = icon else { return Ok(None) };
    let name = PICKER.contains(&i.as_str());
    let mut cs = i.chars();
    let keycap = matches!((cs.next(), cs.next(), cs.next(), cs.next()), (Some('#' | '*' | '0'..='9'), Some('\u{FE0F}'), Some('\u{20E3}'), None));
    // U+1F000–U+1FAFF covers the flags' regional indicators (U+1F1E6–U+1F1FF) too.
    let emoji = keycap || (i.len() <= 32
        && !i.chars().any(|c| c.is_ascii() || c.is_whitespace() || c.is_control())
        && i.chars().next().is_some_and(|c| {
            matches!(c, '\u{1F000}'..='\u{1FAFF}' | '\u{2300}'..='\u{23FF}' | '\u{2600}'..='\u{27BF}' | '\u{2B00}'..='\u{2BFF}' | '\u{3030}' | '\u{303D}' | '\u{3297}' | '\u{3299}'
                | '\u{00A9}' | '\u{00AE}' | '\u{203C}' | '\u{2049}' | '\u{2122}' | '\u{2139}' | '\u{2194}'..='\u{21AA}' | '\u{24C2}' | '\u{25AA}'..='\u{25FE}' | '\u{2934}' | '\u{2935}')
        }));
    if name || emoji { Ok(Some(i)) } else { Err("That isn't an icon Bingsu knows.".into()) }
}

/// rusqlite errors as the strings commands return.
trait Msg<T> {
    fn msg(self) -> Result<T, String>;
}

impl<T> Msg<T> for rusqlite::Result<T> {
    fn msg(self) -> Result<T, String> {
        self.map_err(|e| e.to_string())
    }
}

/// Fills Home's tally once, from the dictations and dictated notes there are when migration 6 runs.
/// Notes made with "Save as note" (process_ms 0) are skipped: their dictation is already counted.
fn backfill_activity(c: &Connection) -> rusqlite::Result<()> {
    let dictations: Vec<(i64, Option<String>, String, f64)> =
        c.prepare("SELECT created_at, app, text, audio_secs FROM dictations")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?.collect::<rusqlite::Result<_>>()?;
    for (at, app, text, secs) in dictations {
        Db::activity(c, at, "dictation", app.as_deref(), &text, secs)?;
    }
    let notes: Vec<(i64, String, Option<String>)> =
        c.prepare("SELECT created_at, text, stats FROM notes WHERE kind = 'dictated'")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
    for (at, text, stats) in notes {
        let stats: serde_json::Value = stats.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        if let Some(secs) = stats["audio_secs"].as_f64()
            && stats["process_ms"].as_f64() != Some(0.0)
        {
            Db::activity(c, at, "note", None, &text, secs)?;
        }
    }
    Ok(())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Line {
    pub id: i64,
    pub meeting_id: i64,
    pub track: String,
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
    pub hidden: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Note {
    pub id: String,
    pub kind: String,
    pub text: String,
    pub created_at: i64,
    pub stats: Option<serde_json::Value>,
}

/// A note in the Trash, with when it went there.
#[derive(Clone, Debug, Serialize)]
pub struct TrashedNote {
    #[serde(flatten)]
    pub note: Note,
    pub trashed_at: i64,
}

/// A hotkey dictation, kept in History (P10.3).
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Dictation {
    pub id: String,
    pub text: String,
    /// The app it was typed into, if known.
    pub app: Option<String>,
    pub created_at: i64,
    pub audio_secs: f32,
    pub has_audio: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Hit {
    /// note, meeting
    pub kind: String,
    pub id: String,
    pub title: String,
    pub snippet: String,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// Turns what you typed into a safe FTS5 query: every word is a quoted prefix.
fn fts_query(q: &str) -> String {
    q.split_whitespace()
        .map(|w| w.chars().filter(|c| c.is_alphanumeric()).collect::<String>())
        .filter(|w| !w.is_empty())
        .map(|w| format!("\"{w}\"*"))
        .collect::<Vec<_>>()
        .join(" ")
}

impl Db {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        let conn = Connection::open(path).map_err(|e| format!("Couldn't open {}: {e}", path.display()))?;
        conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;")
            .map_err(|e| e.to_string())?;
        let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).map_err(|e| e.to_string())?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version.max(0) as usize) {
            let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
            tx.execute_batch(sql).map_err(|e| format!("Migration {} failed: {e}", i + 1))?;
            if i + 1 == ACTIVITY_MIGRATION {
                backfill_activity(&tx).map_err(|e| format!("Migration {} failed: {e}", i + 1))?;
            }
            tx.execute_batch(&format!("PRAGMA user_version = {}", i + 1)).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
        }
        Ok(Self(Mutex::new(conn)))
    }

    fn with<T>(&self, f: impl FnOnce(&Connection) -> rusqlite::Result<T>) -> Result<T, String> {
        f(&self.0.lock().unwrap()).map_err(|e| e.to_string())
    }

    /// One transaction, with errors as plain strings so a rule can refuse partway and change nothing.
    fn tx<T>(&self, f: impl FnOnce(&Connection) -> Result<T, String>) -> Result<T, String> {
        let conn = self.0.lock().unwrap();
        let tx = conn.unchecked_transaction().msg()?;
        let out = f(&tx)?;
        tx.commit().msg()?;
        Ok(out)
    }

    fn index(conn: &Connection, kind: &str, r: &str, text: &str) -> rusqlite::Result<()> {
        conn.execute("DELETE FROM search WHERE kind = ?1 AND ref = ?2", params![kind, r])?;
        if !text.trim().is_empty() {
            conn.execute("INSERT INTO search (kind, ref, text) VALUES (?1, ?2, ?3)", params![kind, r, text])?;
        }
        Ok(())
    }

    // ---------- History (P10.3) ----------

    pub fn add_dictation(&self, d: &Dictation) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "INSERT INTO dictations (id, text, app, created_at, audio_secs, has_audio) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![d.id, d.text, d.app, d.created_at, d.audio_secs, d.has_audio],
            )?;
            Self::activity(c, d.created_at, "dictation", d.app.as_deref(), &d.text, d.audio_secs.into())?;
            Self::index(c, "dictation", &d.id, &d.text)
        })
    }

    // ---------- Home's tally (v1.8) ----------

    fn activity(c: &Connection, at: i64, kind: &str, app: Option<&str>, text: &str, secs: f64) -> rusqlite::Result<()> {
        let words = text.split_whitespace().count() as i64;
        c.execute("INSERT INTO activity (at, kind, app, words, secs) VALUES (?1, ?2, ?3, ?4, ?5)", params![at, kind, app, words, secs]).map(|_| ())
    }

    /// A dictation History doesn't keep, or a dictated note that just finished: counted, text not kept.
    pub fn add_activity(&self, at: i64, kind: &str, app: Option<&str>, text: &str, secs: f64) -> Result<(), String> {
        self.with(|c| Self::activity(c, at, kind, app, text, secs))
    }

    /// Home: activity since `since_ms` (oldest first), all-time totals, and meetings outside the Trash.
    pub fn home_stats(&self, since_ms: i64) -> Result<HomeStats, String> {
        self.with(|c| {
            let events = c
                .prepare("SELECT at, words, secs, app, kind FROM activity WHERE at >= ?1 ORDER BY at")?
                .query_map(params![since_ms], |r| Ok(ActivityEvent { at: r.get(0)?, words: r.get(1)?, secs: r.get(2)?, app: r.get(3)?, kind: r.get(4)? }))?
                .collect::<rusqlite::Result<_>>()?;
            let total = c.query_row("SELECT COALESCE(SUM(words), 0), COALESCE(SUM(secs), 0.0), COUNT(*) FROM activity", [], |r| {
                Ok(Totals { words: r.get(0)?, secs: r.get(1)?, count: r.get(2)? })
            })?;
            let (count, total_ms): (i64, i64) =
                c.query_row("SELECT COUNT(*), COALESCE(SUM(ended_at - started_at), 0) FROM meetings WHERE trashed_at IS NULL", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
            let (me_ms, them_ms): (i64, i64) = c.query_row(
                "SELECT COALESCE(SUM(CASE WHEN l.track = 'me' THEN l.end_ms - l.start_ms END), 0),
                        COALESCE(SUM(CASE WHEN l.track != 'me' THEN l.end_ms - l.start_ms END), 0)
                 FROM lines l JOIN meetings m ON m.id = l.meeting_id WHERE m.trashed_at IS NULL AND l.hidden = 0",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )?;
            let starts = c.prepare("SELECT started_at FROM meetings WHERE trashed_at IS NULL ORDER BY started_at")?.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
            Ok(HomeStats { events, total, meetings: MeetingTotals { count, total_ms, me_ms, them_ms, starts } })
        })
    }

    // ---------- Folders (v1.8) ----------

    const FOLDER_COLS: &'static str = "SELECT f.id, f.name, f.icon, f.position, f.color,
        (SELECT COUNT(*) FROM folder_meetings fm JOIN meetings m ON m.id = fm.meeting_id WHERE fm.folder_id = f.id AND m.trashed_at IS NULL)
        FROM folders f";

    fn row_to_folder(r: &rusqlite::Row) -> rusqlite::Result<Folder> {
        Ok(Folder { id: r.get(0)?, name: r.get(1)?, icon: r.get(2)?, position: r.get(3)?, color: r.get(4)?, count: r.get(5)? })
    }

    fn folder(c: &Connection, id: i64) -> Result<Folder, String> {
        c.query_row(&format!("{} WHERE f.id = ?1", Self::FOLDER_COLS), params![id], Self::row_to_folder).optional().msg()?.ok_or_else(|| FOLDER_GONE.into())
    }

    fn all_folders(c: &Connection) -> rusqlite::Result<Vec<Folder>> {
        c.prepare(&format!("{} ORDER BY f.position, f.id", Self::FOLDER_COLS))?.query_map([], Self::row_to_folder)?.collect()
    }

    fn meeting_exists(c: &Connection, id: i64) -> Result<(), String> {
        let n: i64 = c.query_row("SELECT COUNT(*) FROM meetings WHERE id = ?1", params![id], |r| r.get(0)).msg()?;
        if n == 0 { Err(MEETING_GONE.into()) } else { Ok(()) }
    }

    /// Refuses a name another folder has in any case (Unicode-aware, unlike NOCASE, which backs it up).
    fn name_free(c: &Connection, name: &str, except: Option<i64>) -> Result<(), String> {
        let lower = name.to_lowercase();
        match Self::all_folders(c).msg()?.into_iter().find(|f| Some(f.id) != except && f.name.to_lowercase() == lower) {
            Some(f) => Err(format!("You already have a folder called {}.", f.name)),
            None => Ok(()),
        }
    }

    /// Positions 0..n in this order.
    fn renumber(c: &Connection, ids: &[i64]) -> rusqlite::Result<()> {
        for (i, id) in ids.iter().enumerate() {
            c.execute("UPDATE folders SET position = ?2 WHERE id = ?1", params![id, i as i64])?;
        }
        Ok(())
    }

    fn folders_of(c: &Connection, meeting_id: i64) -> rusqlite::Result<Vec<i64>> {
        c.prepare("SELECT fm.folder_id FROM folder_meetings fm JOIN folders f ON f.id = fm.folder_id WHERE fm.meeting_id = ?1 ORDER BY f.position, f.id")?
            .query_map(params![meeting_id], |r| r.get(0))?
            .collect()
    }

    pub fn folders(&self) -> Result<Vec<Folder>, String> {
        self.with(Self::all_folders)
    }

    /// A new folder goes last. With `meeting_id`, that meeting is filed in it in the same step.
    pub fn create_folder(&self, name: &str, icon: Option<String>, color: Option<String>, meeting_id: Option<i64>) -> Result<Folder, String> {
        let (name, icon, color) = (folder_name(name)?, folder_icon(icon)?, folder_color(color)?);
        self.tx(|c| {
            Self::name_free(c, &name, None)?;
            if let Some(m) = meeting_id {
                Self::meeting_exists(c, m)?;
            }
            c.execute(
                "INSERT INTO folders (name, icon, color, position, created_at) VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(position) + 1, 0) FROM folders), ?4)",
                params![name, icon, color, now_ms()],
            )
            .msg()?;
            let id = c.last_insert_rowid();
            if let Some(m) = meeting_id {
                c.execute("INSERT INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?1, ?2, ?3)", params![id, m, now_ms()]).msg()?;
            }
            Self::folder(c, id)
        })
    }

    pub fn rename_folder(&self, id: i64, name: &str) -> Result<Folder, String> {
        let name = folder_name(name)?;
        self.tx(|c| {
            Self::folder(c, id)?;
            Self::name_free(c, &name, Some(id))?;
            c.execute("UPDATE folders SET name = ?2 WHERE id = ?1", params![id, name]).msg()?;
            Self::folder(c, id)
        })
    }

    /// A folder's look: its icon and its color, set together from the sheet.
    pub fn set_folder_icon(&self, id: i64, icon: Option<String>, color: Option<String>) -> Result<Folder, String> {
        let (icon, color) = (folder_icon(icon)?, folder_color(color)?);
        self.tx(|c| {
            Self::folder(c, id)?;
            c.execute("UPDATE folders SET icon = ?2, color = ?3 WHERE id = ?1", params![id, icon, color]).msg()?;
            Self::folder(c, id)
        })
    }

    /// Moves a folder to index `to` (clamped); positions stay 0..n.
    pub fn move_folder(&self, id: i64, to: i64) -> Result<Vec<Folder>, String> {
        self.tx(|c| {
            Self::folder(c, id)?;
            let mut ids: Vec<i64> = Self::all_folders(c).msg()?.into_iter().map(|f| f.id).filter(|f| *f != id).collect();
            ids.insert(to.clamp(0, ids.len() as i64) as usize, id);
            Self::renumber(c, &ids).msg()?;
            Self::all_folders(c).msg()
        })
    }

    /// The folder goes; its meetings stay, and stay in their other folders.
    pub fn delete_folder(&self, id: i64) -> Result<(), String> {
        self.tx(|c| {
            Self::folder(c, id)?;
            c.execute("DELETE FROM folders WHERE id = ?1", params![id]).msg()?;
            let ids: Vec<i64> = Self::all_folders(c).msg()?.into_iter().map(|f| f.id).collect();
            Self::renumber(c, &ids).msg()
        })
    }

    /// Files a meeting in a folder or takes it out; doing it twice changes nothing. Returns its folders.
    pub fn file_meeting(&self, meeting_id: i64, folder_id: i64, filed: bool) -> Result<Vec<i64>, String> {
        self.tx(|c| {
            Self::folder(c, folder_id)?;
            Self::meeting_exists(c, meeting_id)?;
            if filed {
                c.execute("INSERT OR IGNORE INTO folder_meetings (folder_id, meeting_id, added_at) VALUES (?1, ?2, ?3)", params![folder_id, meeting_id, now_ms()]).msg()?;
            } else {
                c.execute("DELETE FROM folder_meetings WHERE folder_id = ?1 AND meeting_id = ?2", params![folder_id, meeting_id]).msg()?;
            }
            Self::folders_of(c, meeting_id).msg()
        })
    }

    pub fn meeting_folders(&self, meeting_id: i64) -> Result<Vec<i64>, String> {
        self.tx(|c| {
            Self::meeting_exists(c, meeting_id)?;
            Self::folders_of(c, meeting_id).msg()
        })
    }

    /// A folder's meetings outside the Trash, newest first. `query` keeps those whose title, notes or
    /// transcript contain it.
    // ponytail: LIKE folds ASCII case only ("É" doesn't match "é"); a Unicode fold needs ICU or a Rust-side filter.
    pub fn folder_meetings(&self, folder_id: i64, query: Option<&str>) -> Result<Vec<Meeting>, String> {
        let pattern = query.map(str::trim).filter(|q| !q.is_empty()).map(|q| format!("%{}%", q.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")));
        let sql = format!(
            "SELECT {} FROM meetings m JOIN folder_meetings fm ON fm.meeting_id = m.id AND fm.folder_id = ?1
             WHERE m.trashed_at IS NULL AND (?2 IS NULL OR m.title LIKE ?2 ESCAPE '\\' OR m.notes LIKE ?2 ESCAPE '\\'
                OR EXISTS (SELECT 1 FROM lines l WHERE l.meeting_id = m.id AND l.hidden = 0 AND l.text LIKE ?2 ESCAPE '\\'))
             ORDER BY m.started_at DESC, m.id DESC",
            Self::MEETING_COLS
        );
        self.tx(|c| {
            Self::folder(c, folder_id)?;
            c.prepare(&sql).msg()?.query_map(params![folder_id, pattern], Self::row_to_meeting).msg()?.collect::<rusqlite::Result<_>>().msg()
        })
    }

    pub fn dictations(&self) -> Result<Vec<Dictation>, String> {
        self.with(|c| {
            c.prepare("SELECT id, text, app, created_at, audio_secs, has_audio FROM dictations ORDER BY created_at DESC")?
                .query_map([], |r| Ok(Dictation { id: r.get(0)?, text: r.get(1)?, app: r.get(2)?, created_at: r.get(3)?, audio_secs: r.get(4)?, has_audio: r.get::<_, i64>(5)? != 0 }))?
                .collect()
        })
    }

    pub fn delete_dictation(&self, id: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("DELETE FROM search WHERE kind = 'dictation' AND ref = ?1", params![id])?;
            c.execute("DELETE FROM dictations WHERE id = ?1", params![id]).map(|_| ())
        })
    }

    /// Dictations older than `cutoff` (ms) that still have audio, for the keep-for sweep (D28).
    pub fn dictations_with_audio_before(&self, cutoff: i64) -> Result<Vec<String>, String> {
        self.with(|c| c.prepare("SELECT id FROM dictations WHERE has_audio = 1 AND created_at < ?1")?.query_map(params![cutoff], |r| r.get(0))?.collect())
    }

    pub fn dictations_before(&self, cutoff: i64) -> Result<Vec<String>, String> {
        self.with(|c| c.prepare("SELECT id FROM dictations WHERE created_at < ?1")?.query_map(params![cutoff], |r| r.get(0))?.collect())
    }

    pub fn set_dictation_audio(&self, id: &str, has_audio: bool) -> Result<(), String> {
        self.with(|c| c.execute("UPDATE dictations SET has_audio = ?2 WHERE id = ?1", params![id, has_audio]).map(|_| ()))
    }

    // ---------- Notes ----------

    pub fn notes(&self) -> Result<Vec<Note>, String> {
        self.with(|c| {
            let mut st = c.prepare("SELECT id, kind, text, created_at, stats FROM notes WHERE trashed_at IS NULL ORDER BY created_at DESC")?;
            let rows = st.query_map([], Self::row_to_note)?;
            rows.collect()
        })
    }

    fn row_to_note(r: &rusqlite::Row) -> rusqlite::Result<Note> {
        let stats: Option<String> = r.get(4)?;
        Ok(Note { id: r.get(0)?, kind: r.get(1)?, text: r.get(2)?, created_at: r.get(3)?, stats: stats.and_then(|s| serde_json::from_str(&s).ok()) })
    }

    /// Notes in the Trash, most recently deleted first.
    pub fn trashed_notes(&self) -> Result<Vec<TrashedNote>, String> {
        self.with(|c| {
            let mut st = c.prepare("SELECT id, kind, text, created_at, stats, trashed_at FROM notes WHERE trashed_at IS NOT NULL ORDER BY trashed_at DESC")?;
            let rows = st.query_map([], |r| Ok(TrashedNote { note: Self::row_to_note(r)?, trashed_at: r.get(5)? }))?;
            rows.collect()
        })
    }

    /// Moves a note to the Trash, where search no longer finds it. Saving it again takes it back out.
    pub fn trash_note(&self, id: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE notes SET trashed_at = ?2 WHERE id = ?1", params![id, now_ms()])?;
            Self::index(c, "note", id, "")
        })
    }

    /// Takes a note out of the Trash, back into Notes and search.
    pub fn restore_note(&self, id: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE notes SET trashed_at = NULL WHERE id = ?1", params![id])?;
            let text: Option<String> = c.query_row("SELECT text FROM notes WHERE id = ?1", params![id], |r| r.get(0)).optional()?;
            Self::index(c, "note", id, text.as_deref().unwrap_or(""))
        })
    }

    /// Deletes notes that have been in the Trash for 30 days; returns their ids so their audio can go too.
    pub fn purge_trashed_notes(&self) -> Result<Vec<String>, String> {
        let cutoff = now_ms() - 30 * 24 * 3600 * 1000;
        self.with(|c| {
            let ids = c.prepare("SELECT id FROM notes WHERE trashed_at IS NOT NULL AND trashed_at < ?1")?.query_map(params![cutoff], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
            c.execute("DELETE FROM notes WHERE trashed_at IS NOT NULL AND trashed_at < ?1", params![cutoff])?;
            Ok(ids)
        })
    }

    pub fn save_note(&self, n: &Note) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "INSERT INTO notes (id, kind, text, created_at, stats) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(id) DO UPDATE SET text = excluded.text, stats = excluded.stats, trashed_at = NULL",
                params![n.id, n.kind, n.text, n.created_at, n.stats.as_ref().map(|s| s.to_string())],
            )?;
            Self::index(c, "note", &n.id, &n.text)
        })
    }

    pub fn delete_note(&self, id: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("DELETE FROM notes WHERE id = ?1", params![id])?;
            Self::index(c, "note", id, "")
        })
    }

    /// First launch after Phase 6: copy notes.json into the notes table. notes.json is kept.
    pub fn import_notes(&self, notes: &[Note]) -> Result<usize, String> {
        let count: i64 = self.with(|c| c.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)))?;
        if count > 0 || notes.is_empty() {
            return Ok(0);
        }
        for n in notes {
            self.save_note(n)?;
        }
        let copied: i64 = self.with(|c| c.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0)))?;
        if copied as usize != notes.len() {
            return Err(format!("Copied {copied} of {} notes.", notes.len()));
        }
        Ok(notes.len())
    }

    // ---------- Meetings ----------

    pub fn create_meeting(&self, title: &str) -> Result<i64, String> {
        self.with(|c| {
            c.execute("INSERT INTO meetings (title, started_at, status) VALUES (?1, ?2, 'recording')", params![title, now_ms()])?;
            let id = c.last_insert_rowid();
            Self::index(c, "title", &id.to_string(), title)?;
            Ok(id)
        })
    }

    pub fn finish_meeting(&self, id: i64, ended_at: Option<i64>) -> Result<(), String> {
        self.with(|c| c.execute("UPDATE meetings SET status = 'finished', ended_at = ?2 WHERE id = ?1", params![id, ended_at.unwrap_or_else(now_ms)]).map(|_| ()))
    }

    /// Meetings still marked recording are from a crash: finish them and keep what was saved (P6.3).
    pub fn recover(&self) -> Result<Vec<i64>, String> {
        self.with(|c| {
            let mut st = c.prepare("SELECT id, started_at FROM meetings WHERE status = 'recording'")?;
            let stuck: Vec<(i64, i64)> = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            for (id, started) in &stuck {
                let last: Option<i64> = c.query_row("SELECT MAX(end_ms) FROM lines WHERE meeting_id = ?1", params![id], |r| r.get(0))?;
                c.execute("UPDATE meetings SET status = 'finished', ended_at = ?2 WHERE id = ?1", params![id, started + last.unwrap_or(0)])?;
            }
            Ok(stuck.into_iter().map(|(id, _)| id).collect())
        })
    }

    pub fn rename(&self, id: i64, title: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE meetings SET title = ?2 WHERE id = ?1", params![id, title])?;
            Self::index(c, "title", &id.to_string(), title)
        })
    }

    pub fn set_notes(&self, id: i64, notes: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE meetings SET notes = ?2 WHERE id = ?1", params![id, notes])?;
            Self::index(c, "mnotes", &id.to_string(), notes)
        })
    }

    /// Links a meeting to a calendar event: its title, and a snapshot so the name survives the
    /// event changing or disappearing (P8.6). People are remembered by email.
    pub fn set_event(&self, id: i64, title: &str, snapshot: &str, people: &[(String, String)]) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE meetings SET title = ?2, event = ?3 WHERE id = ?1", params![id, title, snapshot])?;
            Self::index(c, "title", &id.to_string(), title)?;
            for (email, name) in people {
                c.execute("INSERT INTO people (email, name) VALUES (?1, ?2) ON CONFLICT(email) DO UPDATE SET name = excluded.name", params![email, name])?;
            }
            Ok(())
        })
    }

    pub fn set_summary(&self, id: i64, summary: &str, by: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute("UPDATE meetings SET summary = ?2, summary_by = ?3 WHERE id = ?1", params![id, summary, by])?;
            Self::index(c, "summary", &id.to_string(), summary)
        })
    }

    /// Replaces a meeting's chunks (P7.5).
    pub fn set_chunks(&self, meeting_id: i64, chunks: &[(i64, String)]) -> Result<(), String> {
        let conn = self.0.lock().unwrap();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        let run = || -> rusqlite::Result<()> {
            let mut old = tx.prepare("SELECT id, text FROM chunks WHERE meeting_id = ?1")?;
            let rows: Vec<(i64, String)> = old.query_map(params![meeting_id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
            for (id, text) in rows {
                tx.execute("INSERT INTO chunk_search (chunk_search, rowid, text) VALUES ('delete', ?1, ?2)", params![id, text])?;
            }
            tx.execute("DELETE FROM chunks WHERE meeting_id = ?1", params![meeting_id])?;
            for (start, text) in chunks {
                tx.execute("INSERT INTO chunks (meeting_id, start_ms, text) VALUES (?1, ?2, ?3)", params![meeting_id, start, text])?;
                tx.execute("INSERT INTO chunk_search (rowid, text) VALUES (?1, ?2)", params![tx.last_insert_rowid(), text])?;
            }
            Ok(())
        };
        run().map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    /// Finished meetings whose transcripts haven't been chunked yet.
    pub fn unchunked(&self) -> Result<Vec<i64>, String> {
        self.with(|c| {
            c.prepare("SELECT id FROM meetings m WHERE status = 'finished' AND NOT EXISTS (SELECT 1 FROM chunks WHERE meeting_id = m.id) AND EXISTS (SELECT 1 FROM lines WHERE meeting_id = m.id)")?
                .query_map([], |r| r.get(0))?
                .collect()
        })
    }

    /// The top `limit` chunks for a question, by keyword match, numbered from 1.
    pub fn top_chunks(&self, question: &str, limit: usize) -> Result<Vec<Excerpt>, String> {
        let q = fts_any(question);
        if q.is_empty() {
            return Ok(vec![]);
        }
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT ch.meeting_id, m.title, m.started_at, ch.start_ms, ch.text FROM chunk_search s
                 JOIN chunks ch ON ch.id = s.rowid JOIN meetings m ON m.id = ch.meeting_id
                 WHERE chunk_search MATCH ?1 AND m.trashed_at IS NULL ORDER BY rank LIMIT ?2",
            )?;
            let rows = st.query_map(params![q, limit as i64], |r| {
                Ok(Excerpt { n: 0, meeting_id: r.get(0)?, title: r.get(1)?, started_at: r.get(2)?, start_ms: r.get(3)?, text: r.get(4)? })
            })?;
            let mut out: Vec<Excerpt> = rows.collect::<rusqlite::Result<_>>()?;
            for (i, e) in out.iter_mut().enumerate() {
                e.n = i + 1;
            }
            Ok(out)
        })
    }

    fn row_to_meeting(r: &rusqlite::Row) -> rusqlite::Result<Meeting> {
        Ok(Meeting {
            id: r.get(0)?,
            title: r.get(1)?,
            started_at: r.get(2)?,
            ended_at: r.get(3)?,
            status: r.get(4)?,
            notes: r.get(5)?,
            summary: r.get(6)?,
            trashed_at: r.get(7)?,
            preview: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
            event: r.get(9)?,
            summary_by: r.get(10)?,
            folders: r.get::<_, Option<String>>(11)?.map(|s| s.split(',').filter_map(|id| id.parse().ok()).collect()).unwrap_or_default(),
        })
    }

    const MEETING_COLS: &'static str = "m.id, m.title, m.started_at, m.ended_at, m.status, m.notes, m.summary, m.trashed_at,
        (SELECT group_concat(text, ' ') FROM (SELECT text FROM lines WHERE meeting_id = m.id AND hidden = 0 ORDER BY start_ms LIMIT 3)), m.event, m.summary_by,
        (SELECT group_concat(fm.folder_id, ',' ORDER BY f.position, f.id) FROM folder_meetings fm JOIN folders f ON f.id = fm.folder_id WHERE fm.meeting_id = m.id)";

    pub fn meetings(&self, trashed: bool) -> Result<Vec<Meeting>, String> {
        let sql = format!(
            "SELECT {} FROM meetings m WHERE (m.trashed_at IS NOT NULL) = ?1 ORDER BY m.started_at DESC",
            Self::MEETING_COLS
        );
        self.with(|c| c.prepare(&sql)?.query_map(params![trashed], Self::row_to_meeting)?.collect())
    }

    pub fn meeting(&self, id: i64) -> Result<(Meeting, Vec<Line>), String> {
        let sql = format!("SELECT {} FROM meetings m WHERE m.id = ?1", Self::MEETING_COLS);
        self.with(|c| {
            let m = c.query_row(&sql, params![id], Self::row_to_meeting)?;
            let mut st = c.prepare("SELECT id, meeting_id, track, start_ms, end_ms, text, hidden FROM lines WHERE meeting_id = ?1 ORDER BY start_ms, id")?;
            let lines = st.query_map(params![id], Self::row_to_line)?.collect::<rusqlite::Result<_>>()?;
            Ok((m, lines))
        })
    }

    fn row_to_line(r: &rusqlite::Row) -> rusqlite::Result<Line> {
        Ok(Line { id: r.get(0)?, meeting_id: r.get(1)?, track: r.get(2)?, start_ms: r.get(3)?, end_ms: r.get(4)?, text: r.get(5)?, hidden: r.get::<_, i64>(6)? != 0 })
    }

    pub fn add_line(&self, meeting_id: i64, track: &str, start_ms: i64, end_ms: i64, text: &str) -> Result<Line, String> {
        self.with(|c| {
            c.execute(
                "INSERT INTO lines (meeting_id, track, start_ms, end_ms, text) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![meeting_id, track, start_ms, end_ms, text],
            )?;
            let id = c.last_insert_rowid();
            c.execute("INSERT INTO search (kind, ref, text) VALUES ('line', ?1, ?2)", params![meeting_id.to_string(), text])?;
            Ok(Line { id, meeting_id, track: track.into(), start_ms, end_ms, text: text.into(), hidden: false })
        })
    }

    pub fn set_hidden(&self, line_id: i64, hidden: bool) -> Result<(), String> {
        self.with(|c| c.execute("UPDATE lines SET hidden = ?2 WHERE id = ?1", params![line_id, hidden]).map(|_| ()))
    }

    pub fn trash(&self, id: i64, trashed: bool) -> Result<(), String> {
        self.with(|c| c.execute("UPDATE meetings SET trashed_at = ?2 WHERE id = ?1", params![id, trashed.then(now_ms)]).map(|_| ()))
    }

    /// Deletes a meeting for good; returns its id so the caller can remove its audio folder.
    pub fn delete_meeting(&self, id: i64) -> Result<(), String> {
        self.with(|c| {
            let r = id.to_string();
            c.execute("DELETE FROM search WHERE ref = ?1 AND kind IN ('line', 'title', 'mnotes', 'summary')", params![r])?;
            c.execute("DELETE FROM meetings WHERE id = ?1", params![id]).map(|_| ())
        })
    }

    /// Trashed meetings older than 30 days.
    pub fn expired_trash(&self) -> Result<Vec<i64>, String> {
        let cutoff = now_ms() - 30 * 24 * 3600 * 1000;
        self.with(|c| c.prepare("SELECT id FROM meetings WHERE trashed_at IS NOT NULL AND trashed_at < ?1")?.query_map(params![cutoff], |r| r.get(0))?.collect())
    }

    /// Search across notes, titles, meeting notes, summaries and transcripts. Trashed meetings never match.
    pub fn search(&self, q: &str) -> Result<Vec<Hit>, String> {
        let query = fts_query(q);
        if query.is_empty() {
            return Ok(vec![]);
        }
        self.with(|c| {
            let mut st = c.prepare(
                "SELECT s.kind, s.ref, snippet(search, 2, '[', ']', '…', 12),
                        coalesce(m.title, ''), m.trashed_at
                 FROM search s LEFT JOIN meetings m ON s.kind NOT IN ('note', 'dictation') AND m.id = CAST(s.ref AS INTEGER)
                 WHERE search MATCH ?1 ORDER BY rank LIMIT 60",
            )?;
            let rows = st.query_map(params![query], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, Option<i64>>(4)?))
            })?;
            let mut hits: Vec<Hit> = vec![];
            for row in rows {
                let (kind, r, snippet, title, trashed) = row?;
                if trashed.is_some() {
                    continue;
                }
                let kind = match kind.as_str() { "note" => "note", "dictation" => "dictation", _ => "meeting" };
                if hits.iter().any(|h| h.kind == kind && h.id == r) {
                    continue;
                }
                hits.push(Hit { kind: kind.into(), id: r, title, snippet });
            }
            Ok(hits)
        })
    }

    pub fn counts(&self) -> Result<(i64, i64), String> {
        self.with(|c| Ok((c.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?, c.query_row("SELECT COUNT(*) FROM meetings", [], |r| r.get(0))?)))
    }

    /// Delete all (P6.8): every note, meeting and line, folders and Home's tally, in one transaction.
    pub fn delete_everything(&self) -> Result<(), String> {
        let conn = self.0.lock().unwrap();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        tx.execute_batch("DELETE FROM lines; DELETE FROM chunks; INSERT INTO chunk_search (chunk_search) VALUES ('delete-all'); DELETE FROM meetings; DELETE FROM notes; DELETE FROM dictations; DELETE FROM search; DELETE FROM folder_meetings; DELETE FROM folders; DELETE FROM activity;").map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }
}

/// Markdown export (P6.8): notes first, then the transcript with mm:ss timestamps.
pub fn markdown(m: &Meeting, lines: &[Line]) -> String {
    let mut out = format!("# {}\n\n", m.title);
    if let Some(s) = &m.summary {
        out += &format!("## Summary\n\n{s}\n\n");
    }
    if !m.notes.trim().is_empty() {
        out += &format!("## My notes\n\n{}\n\n", m.notes.trim());
    }
    out += "## Transcript\n\n";
    for l in lines.iter().filter(|l| !l.hidden) {
        let s = l.start_ms / 1000;
        out += &format!("**{}** {:02}:{:02}  {}\n\n", if l.track == "me" { "You" } else { "Them" }, s / 60, s % 60, l.text);
    }
    out
}

/// Writes a file through a temporary name and a rename, so a crash never leaves half a file.
pub fn write_atomic(path: &Path, contents: &str) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db(name: &str) -> (Db, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("bingsu-db-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        (Db::open(&dir.join("bingsu.db")).unwrap(), dir)
    }

    #[test]
    fn migrations_run_once() {
        let (d, dir) = db("mig");
        drop(d);
        let d = Db::open(&dir.join("bingsu.db")).unwrap();
        let v: i64 = d.with(|c| c.query_row("PRAGMA user_version", [], |r| r.get(0))).unwrap();
        assert_eq!(v, MIGRATIONS.len() as i64);
        let dict = Dictation { id: "d1".into(), text: "ship the onboarding copy".into(), app: Some("Slack".into()), created_at: 5, audio_secs: 2.5, has_audio: true };
        d.add_dictation(&dict).unwrap();
        assert_eq!(d.dictations().unwrap(), vec![dict.clone()]);
        let hits = d.search("onboarding").unwrap();
        assert!(hits.iter().any(|h| h.kind == "dictation" && h.id == "d1"), "{hits:?}");
        assert_eq!(d.dictations_with_audio_before(10).unwrap(), vec!["d1".to_string()]);
        d.set_dictation_audio("d1", false).unwrap();
        assert!(d.dictations_with_audio_before(10).unwrap().is_empty());
        d.delete_dictation("d1").unwrap();
        assert!(d.dictations().unwrap().is_empty() && d.search("onboarding").unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn notes_wait_in_the_trash() {
        let (d, dir) = db("notetrash");
        let n = Note { id: "n1".into(), kind: "typed".into(), text: "Call the venue about the projector".into(), created_at: 1, stats: None };
        d.save_note(&n).unwrap();
        d.trash_note("n1").unwrap();
        assert!(d.notes().unwrap().is_empty(), "a trashed note leaves Notes");
        assert!(d.search("projector").unwrap().is_empty(), "and search");
        let t = d.trashed_notes().unwrap();
        assert_eq!((t.len(), t[0].note.id.as_str()), (1, "n1"));
        d.restore_note("n1").unwrap();
        assert_eq!(d.notes().unwrap().len(), 1);
        assert_eq!(d.search("projector").unwrap().len(), 1, "restored notes are found again");
        // Undo saves the note again, which also takes it out of the Trash.
        d.trash_note("n1").unwrap();
        d.save_note(&n).unwrap();
        assert!(d.trashed_notes().unwrap().is_empty() && d.notes().unwrap().len() == 1);
        // After 30 days in the Trash it goes for good.
        d.trash_note("n1").unwrap();
        d.with(|c| c.execute("UPDATE notes SET trashed_at = 1 WHERE id = 'n1'", [])).unwrap();
        assert_eq!(d.purge_trashed_notes().unwrap(), vec!["n1".to_string()]);
        assert!(d.trashed_notes().unwrap().is_empty() && d.notes().unwrap().is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn meetings_lines_search_and_trash() {
        let (d, dir) = db("meet");
        let id = d.create_meeting("Design review").unwrap();
        d.add_line(id, "them", 0, 2000, "Let's ship the strawberry release on Friday").unwrap();
        d.add_line(id, "me", 2500, 4000, "Sounds good to me").unwrap();
        d.set_notes(id, "Ask about the budget").unwrap();
        d.save_note(&Note { id: "n1".into(), kind: "typed".into(), text: "Buy strawberries".into(), created_at: 1, stats: None }).unwrap();
        let hits = d.search("strawber").unwrap();
        assert_eq!(hits.len(), 2, "{hits:?}");
        assert!(hits.iter().any(|h| h.kind == "meeting" && h.title == "Design review"));
        assert!(hits.iter().any(|h| h.kind == "note" && h.id == "n1"));
        assert_eq!(d.search("budget").unwrap().len(), 1);
        d.trash(id, true).unwrap();
        assert!(d.search("strawberry release").unwrap().is_empty(), "trashed meetings never match");
        assert_eq!(d.meetings(false).unwrap().len(), 0);
        assert_eq!(d.meetings(true).unwrap().len(), 1);
        d.delete_meeting(id).unwrap();
        assert!(d.meeting(id).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn crash_recovery_finishes_meetings() {
        let (d, dir) = db("crash");
        let id = d.create_meeting("Standup").unwrap();
        d.add_line(id, "me", 0, 5000, "hello").unwrap();
        assert_eq!(d.recover().unwrap(), vec![id]);
        let (m, _) = d.meeting(id).unwrap();
        assert_eq!(m.status, "finished");
        assert_eq!(m.ended_at, Some(m.started_at + 5000));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn notes_import_once_and_markdown() {
        let (d, dir) = db("notes");
        let notes = vec![Note { id: "a".into(), kind: "dictated".into(), text: "One".into(), created_at: 2, stats: None }];
        assert_eq!(d.import_notes(&notes).unwrap(), 1);
        assert_eq!(d.import_notes(&notes).unwrap(), 0);
        let id = d.create_meeting("Sync").unwrap();
        d.add_line(id, "them", 65_000, 66_000, "Hi there").unwrap();
        let (m, lines) = d.meeting(id).unwrap();
        let md = markdown(&m, &lines);
        assert!(md.contains("# Sync") && md.contains("**Them** 01:05  Hi there"), "{md}");
        d.delete_everything().unwrap();
        assert_eq!(d.counts().unwrap(), (0, 0));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn ask_finds_chunks_by_meaning_words() {
        let (d, dir) = db("ask");
        let a = d.create_meeting("Launch sync").unwrap();
        d.set_chunks(a, &[(0, "Them: We decided to delay the launch until Friday.".into()), (60_000, "You: Budget looks fine.".into())]).unwrap();
        let b = d.create_meeting("Hiring").unwrap();
        d.set_chunks(b, &[(0, "Them: The new designer starts Monday.".into())]).unwrap();
        let hits = d.top_chunks("When did we decide the launch would happen?", 12).unwrap();
        assert_eq!(hits.first().map(|h| h.meeting_id), Some(a), "{hits:?}");
        assert_eq!(hits[0].n, 1);
        d.set_chunks(a, &[(0, "Them: Replaced.".into())]).unwrap();
        assert!(d.top_chunks("launch", 12).unwrap().is_empty(), "old chunks are gone from the index");
        d.trash(b, true).unwrap();
        assert!(d.top_chunks("designer", 12).unwrap().is_empty(), "trashed meetings are never cited");
        let _ = std::fs::remove_dir_all(dir);
    }

    fn rows(d: &Db, sql: &str) -> i64 {
        d.with(|c| c.query_row(sql, [], |r| r.get(0))).unwrap()
    }

    /// A v1.7 database (migration 5) opened by v1.8: everything kept, no folders, the tally filled once.
    #[test]
    fn migration_from_v1_7_keeps_data_and_fills_the_tally() {
        let dir = std::env::temp_dir().join(format!("bingsu-db-v17-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("bingsu.db");
        {
            let c = Connection::open(&path).unwrap();
            for sql in &MIGRATIONS[..5] {
                c.execute_batch(sql).unwrap();
            }
            c.execute_batch(
                "PRAGMA user_version = 5;
                 INSERT INTO meetings (id, title, started_at, ended_at, status) VALUES (1, 'Design review', 1000, 61000, 'finished');
                 INSERT INTO lines (meeting_id, track, start_ms, end_ms, text) VALUES (1, 'me', 0, 2000, 'Ship it on Friday');
                 INSERT INTO dictations (id, text, app, created_at, audio_secs) VALUES ('d1', 'ship the onboarding copy', 'Slack', 5, 2.5);
                 INSERT INTO dictations (id, text, app, created_at, audio_secs) VALUES ('d2', '  two   words ', NULL, 9, 1.0);
                 INSERT INTO notes (id, kind, text, created_at, stats) VALUES ('n1', 'dictated', 'Remind me about the invoice', 7, '{\"audio_secs\":3.5,\"process_ms\":210}');
                 INSERT INTO notes (id, kind, text, created_at, stats) VALUES ('n2', 'typed', 'Buy strawberries', 8, NULL);
                 INSERT INTO notes (id, kind, text, created_at, stats) VALUES ('n3', 'dictated', 'ship the onboarding copy', 10, '{\"audio_secs\":2.5,\"process_ms\":0}');
                 INSERT INTO notes (id, kind, text, created_at, stats) VALUES ('n4', 'dictated', 'old note', 11, 'not json');",
            )
            .unwrap();
        }
        let d = Db::open(&path).unwrap();
        assert_eq!(rows(&d, "PRAGMA user_version"), MIGRATIONS.len() as i64);
        let (m, lines) = d.meeting(1).unwrap();
        assert_eq!((m.title.as_str(), lines.len(), m.folders.len()), ("Design review", 1, 0));
        assert_eq!(d.notes().unwrap().len(), 4);
        assert_eq!(d.dictations().unwrap().len(), 2);
        assert!(d.folders().unwrap().is_empty(), "no folders after the upgrade");
        let stats = d.home_stats(0).unwrap();
        let got: Vec<(i64, &str, i64)> = stats.events.iter().map(|e| (e.at, e.kind.as_str(), e.words)).collect();
        assert_eq!(got, [(5, "dictation", 4), (7, "note", 5), (9, "dictation", 2)], "typed notes, Save as note copies and notes without stats are skipped");
        assert_eq!(stats.events[0].app.as_deref(), Some("Slack"));
        assert_eq!(stats.total, Totals { words: 11, secs: 7.0, count: 3 });
        assert_eq!((stats.meetings.count, stats.meetings.total_ms, stats.meetings.me_ms), (1, 60_000, 2000));
        drop(d);
        let d = Db::open(&path).unwrap();
        assert_eq!(d.home_stats(0).unwrap().total.count, 3, "filled once");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn folder_names_follow_the_rules() {
        assert_eq!(folder_name("  Acme  ").unwrap(), "Acme");
        for blank in ["", "   ", "\t\n", "\u{202E}\u{2066}", " \u{202E} "] {
            assert_eq!(folder_name(blank).unwrap_err(), "Give the folder a name.", "{blank:?}");
        }
        assert_eq!(folder_name(&"a".repeat(61)).unwrap_err(), "Keep folder names to 60 characters or fewer.");
        assert_eq!(folder_name(&"é".repeat(60)).unwrap(), "é".repeat(60), "60 characters, not bytes");
        assert_eq!(folder_name("\u{202E}gnp.exe\u{202C}").unwrap(), "gnp.exe", "bidi overrides stripped");
        assert_eq!(folder_name("Ac\u{2067}me\u{2069}").unwrap(), "Acme", "bidi isolates stripped");
        assert_eq!(folder_name("Ac\u{7}me\n").unwrap(), "Acme", "control characters stripped");
        for kept in ["Café Ünïcödé", "🚀 Launch", "مرحبا", "日本の会議", "👩‍💻 Eng"] {
            assert_eq!(folder_name(kept).unwrap(), kept);
        }

        let (d, dir) = db("names");
        let acme = d.create_folder(" Acme ", None, None, None).unwrap();
        assert_eq!(acme.name, "Acme");
        assert_eq!(d.create_folder("acme", None, None, None).unwrap_err(), "You already have a folder called Acme.");
        let hiring = d.create_folder("Hiring", None, None, None).unwrap();
        assert_eq!(d.rename_folder(hiring.id, "ACME").unwrap_err(), "You already have a folder called Acme.");
        assert_eq!(d.rename_folder(acme.id, "ACME").unwrap().name, "ACME", "its own name in another case");
        d.create_folder("Ärzte", None, None, None).unwrap();
        assert_eq!(d.create_folder("ärzte", None, None, None).unwrap_err(), "You already have a folder called Ärzte.", "case beyond ASCII");
        assert_eq!(d.rename_folder(acme.id, "   ").unwrap_err(), "Give the folder a name.");
        assert_eq!(d.folders().unwrap().iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["ACME", "Hiring", "Ärzte"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn folder_colors_are_finders_tags() {
        let (d, _dir) = db("colors");
        let f = d.create_folder("Acme", None, Some("blue".into()), None).unwrap();
        assert_eq!(f.color.as_deref(), Some("blue"));
        assert_eq!(d.set_folder_icon(f.id, Some("🚀".into()), Some("purple".into())).unwrap().color.as_deref(), Some("purple"));
        assert!(d.set_folder_icon(f.id, None, Some("red; DROP TABLE folders".into())).is_err());
        assert_eq!(d.set_folder_icon(f.id, None, None).unwrap().color, None);
    }

    /// The emoji picker offers every emoji in src/emojiData.ts; each must be accepted here.
    #[test]
    fn every_emoji_in_the_picker_is_allowed() {
        let data = std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../src/emojiData.ts")).unwrap();
        let mut n = 0;
        for line in data.lines().filter(|l| l.trim_start().starts_with("[\"")) {
            let group: (String, String) = serde_json::from_str(line.trim().trim_end_matches(',')).unwrap();
            for e in group.1.lines().filter_map(|l| l.split(' ').next()) {
                assert!(folder_icon(Some(e.into())).is_ok(), "{e} ({:?})", e.chars().map(|c| format!("U+{:04X}", c as u32)).collect::<Vec<_>>());
                n += 1;
            }
        }
        assert!(n > 1800, "{n} emoji");
    }

    #[test]
    fn folder_icons_follow_the_rules() {
        for ok in ["briefcase", "building-2", "bookmark", "👩‍💻", "🇮🇳", "👍🏽", "❤️", "🚀", "⭐", "〰️"] {
            assert_eq!(folder_icon(Some(ok.into())).unwrap().as_deref(), Some(ok), "{ok}");
        }
        assert_eq!(folder_icon(None).unwrap(), None);
        let ten_kb = "x".repeat(10_240);
        let emoji_kb = "🚀".repeat(2560);
        let refused = [
            "a🚀", "🚀a", "🚀 ", "", "Briefcase", "ab", "a-1", "users", "house", "trash-2", "brief case", "../../etc/passwd", "/Users/you/icon.png", "file:///etc/passwd",
            "<img src=x onerror=alert(1)>", "\u{202E}🚀", "é", "😀\u{0}", &ten_kb, &emoji_kb, "abcdefghijklmnopqrstuvwxyz0123456",
        ];
        for bad in refused {
            assert_eq!(folder_icon(Some(bad.into())).unwrap_err(), "That isn't an icon Bingsu knows.", "{bad:?}");
        }
        let (d, dir) = db("icons");
        let f = d.create_folder("Acme", Some("🚀".into()), None, None).unwrap();
        assert_eq!(f.icon.as_deref(), Some("🚀"));
        assert!(d.set_folder_icon(f.id, Some("<svg onload=x>".into()), None).is_err());
        assert!(d.create_folder("Evil", Some("../x".into()), None, None).is_err());
        assert_eq!(d.folders().unwrap().len(), 1, "a refused icon makes no folder");
        assert_eq!(d.set_folder_icon(f.id, Some("briefcase".into()), None).unwrap().icon.as_deref(), Some("briefcase"));
        assert_eq!(d.set_folder_icon(f.id, None, None).unwrap().icon, None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn filing_meetings_in_folders() {
        let (d, dir) = db("filing");
        let (a, b) = (d.create_meeting("Customer call").unwrap(), d.create_meeting("Standup").unwrap());
        let acme = d.create_folder("Acme", None, None, None).unwrap().id;
        let hiring = d.create_folder("Hiring", None, None, None).unwrap().id;
        assert_eq!(d.file_meeting(a, acme, true).unwrap(), [acme]);
        assert_eq!(d.file_meeting(a, acme, true).unwrap(), [acme], "filing twice");
        assert_eq!(rows(&d, "SELECT COUNT(*) FROM folder_meetings"), 1, "is one row");
        assert_eq!(d.file_meeting(a, hiring, true).unwrap(), [acme, hiring], "two folders, in sidebar order");
        assert_eq!(d.meetings(false).unwrap().iter().find(|m| m.id == a).unwrap().folders, [acme, hiring]);
        assert_eq!(d.meeting(a).unwrap().0.folders, [acme, hiring]);
        assert_eq!(d.folder_meetings(hiring, None).unwrap()[0].folders, [acme, hiring]);
        assert_eq!(d.file_meeting(a, acme, false).unwrap(), [hiring], "unfiled");
        assert_eq!(d.file_meeting(a, acme, false).unwrap(), [hiring], "unfiling twice");
        assert_eq!(d.meeting_folders(a).unwrap(), [hiring]);
        let count = |id: i64| d.folders().unwrap().into_iter().find(|f| f.id == id).unwrap().count;
        assert_eq!((count(acme), count(hiring)), (0, 1));

        d.trash(a, true).unwrap();
        assert_eq!(count(hiring), 0, "counts exclude the Trash");
        assert!(d.folder_meetings(hiring, None).unwrap().is_empty());
        assert_eq!(d.meeting_folders(a).unwrap(), [hiring], "the filing is kept in the Trash");
        d.trash(a, false).unwrap();
        assert_eq!(count(hiring), 1, "restore puts it back");
        assert_eq!(d.folder_meetings(hiring, None).unwrap()[0].id, a);
        d.delete_meeting(a).unwrap();
        assert_eq!(rows(&d, "SELECT COUNT(*) FROM folder_meetings"), 0, "deleting forever takes it out of every folder");

        let new = d.create_folder("New", None, None, Some(b)).unwrap();
        assert_eq!((new.count, new.position), (1, 2), "New Folder… files the meeting, and goes last");
        d.file_meeting(b, acme, true).unwrap();
        assert!(d.create_folder("Nope", None, None, Some(9999)).is_err());
        assert!(!d.folders().unwrap().iter().any(|f| f.name == "Nope"), "an unknown meeting makes no folder");
        d.delete_folder(acme).unwrap();
        assert_eq!(d.meetings(false).unwrap().len(), 1, "its meetings stay");
        assert_eq!(d.meeting(b).unwrap().0.folders, [new.id], "and stay in their other folders");
        let positions: Vec<(String, i64)> = d.folders().unwrap().into_iter().map(|f| (f.name, f.position)).collect();
        assert_eq!(positions, [("Hiring".to_string(), 0), ("New".to_string(), 1)]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn move_folder_orders_and_clamps() {
        let (d, dir) = db("move");
        let ids: Vec<i64> = ["A", "B", "C", "D"].iter().map(|n| d.create_folder(n, None, None, None).unwrap().id).collect();
        let order = |fs: Vec<Folder>| {
            assert!(fs.iter().enumerate().all(|(i, f)| f.position == i as i64), "dense positions: {fs:?}");
            fs.into_iter().map(|f| f.name).collect::<String>()
        };
        assert_eq!(order(d.move_folder(ids[3], 0).unwrap()), "DABC");
        assert_eq!(order(d.move_folder(ids[3], 99).unwrap()), "ABCD", "past the end is last");
        assert_eq!(order(d.move_folder(ids[2], -5).unwrap()), "CABD", "before the start is first");
        assert_eq!(order(d.move_folder(ids[2], 2).unwrap()), "ABCD");
        assert_eq!(order(d.move_folder(ids[1], 1).unwrap()), "ABCD", "where it is");
        assert_eq!(order(d.folders().unwrap()), "ABCD", "kept");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A stale page or a hostile IPC call: an error, and nothing else changes.
    #[test]
    fn unknown_folder_and_meeting_ids_change_nothing() {
        let (d, dir) = db("unknown");
        let m = d.create_meeting("Pricing").unwrap();
        let f = d.create_folder("Acme", Some("🚀".into()), None, Some(m)).unwrap().id;
        let snapshot = |d: &Db| format!("{:?}{:?}{}", d.folders().unwrap(), d.meeting_folders(m).unwrap(), rows(d, "SELECT COUNT(*) FROM folder_meetings"));
        let before = snapshot(&d);
        for id in [-1, 0, 9999, i64::MAX, i64::MIN] {
            assert_eq!(d.rename_folder(id, "Other").unwrap_err(), FOLDER_GONE);
            assert!(d.set_folder_icon(id, None, None).is_err());
            assert!(d.move_folder(id, 0).is_err());
            assert!(d.delete_folder(id).is_err());
            assert!(d.folder_meetings(id, None).is_err());
            assert_eq!(d.file_meeting(m, id, true).unwrap_err(), FOLDER_GONE);
            assert_eq!(d.file_meeting(id, f, true).unwrap_err(), MEETING_GONE);
            assert!(d.file_meeting(id, f, false).is_err());
            assert!(d.meeting_folders(id).is_err());
        }
        assert_eq!(snapshot(&d), before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn folder_search_matches_literally() {
        let (d, dir) = db("fsearch");
        let f = d.create_folder("Acme", None, None, None).unwrap().id;
        let mk = |title: &str| {
            let id = d.create_meeting(title).unwrap();
            d.file_meeting(id, f, true).unwrap();
            id
        };
        let growth = mk("Growth at 100% plan");
        let q1 = mk("Q1_review");
        let budget = mk("Weekly sync");
        d.add_line(budget, "them", 0, 1000, "The BUDGET is approved").unwrap();
        let echo = d.add_line(budget, "me", 0, 1000, "zebra crossing").unwrap();
        d.set_hidden(echo.id, true).unwrap();
        d.set_notes(q1, "Ask Priya about hiring").unwrap();
        let outside = d.create_meeting("100% outside the folder").unwrap();
        let find = |q: Option<&str>| d.folder_meetings(f, q).unwrap().into_iter().map(|m| m.id).collect::<Vec<_>>();
        assert_eq!(find(Some("%")), [growth], "% is literal");
        assert_eq!(find(Some("_")), [q1], "_ is literal");
        assert_eq!(find(Some("0%")), [growth]);
        assert_eq!(find(Some("budget")), [budget], "transcript, any case");
        assert_eq!(find(Some("PRIYA")), [q1], "notes");
        assert!(find(Some("zebra")).is_empty(), "hidden echo lines don't count");
        assert!(find(Some("\\")).is_empty());
        assert_eq!(find(Some("  ")), [budget, q1, growth], "blank is everything, newest first");
        assert_eq!(find(None).len(), 3);
        assert!(!find(Some("100")).contains(&outside));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn home_tally_counts_dictations_and_dictated_notes_only() {
        let (d, dir) = db("tally");
        let count = |d: &Db| d.home_stats(0).unwrap().total.count;
        d.add_dictation(&Dictation { id: "d1".into(), text: "ship the onboarding copy".into(), app: Some("Slack".into()), created_at: 1000, audio_secs: 2.0, has_audio: true }).unwrap();
        assert_eq!(count(&d), 1, "a hotkey dictation adds one row");
        d.add_activity(2000, "note", None, "Remind me to send the invoice", 3.0).unwrap();
        assert_eq!(count(&d), 2, "a dictated note adds one row");
        let mut typed = Note { id: "t1".into(), kind: "typed".into(), text: "Buy strawberries".into(), created_at: 1, stats: None };
        d.save_note(&typed).unwrap();
        typed.text = "Buy strawberries and milk".into();
        d.save_note(&typed).unwrap();
        d.save_note(&Note { id: "n1".into(), kind: "dictated".into(), text: "Edited after".into(), created_at: 2000, stats: Some(serde_json::json!({ "audio_secs": 3.0 })) }).unwrap();
        assert_eq!(count(&d), 2, "typed notes, edits and re-saves add none");
        d.delete_dictation("d1").unwrap();
        assert_eq!(count(&d), 2, "History's keep-for deleting a dictation leaves the tally");

        let stats = d.home_stats(1500).unwrap();
        assert_eq!(stats.events, [ActivityEvent { at: 2000, words: 6, secs: 3.0, app: None, kind: "note".into() }], "since filter");
        assert_eq!(stats.total, Totals { words: 10, secs: 5.0, count: 2 }, "totals are all-time");
        assert_eq!(d.home_stats(0).unwrap().events.iter().map(|e| e.at).collect::<Vec<_>>(), [1000, 2000], "oldest first");

        let m = d.create_meeting("Sync").unwrap();
        d.add_line(m, "me", 0, 1000, "Hi").unwrap();
        d.add_line(m, "them", 1000, 4000, "Hello there").unwrap();
        d.add_line(m, "system", 4000, 5000, "Other track").unwrap();
        let echo = d.add_line(m, "me", 1000, 4000, "Hello there").unwrap();
        d.set_hidden(echo.id, true).unwrap();
        d.finish_meeting(m, Some(d.meeting(m).unwrap().0.started_at + 90_000)).unwrap();
        let gone = d.create_meeting("Trashed").unwrap();
        d.add_line(gone, "me", 0, 50_000, "Not counted").unwrap();
        d.trash(gone, true).unwrap();
        let mt = d.home_stats(0).unwrap().meetings;
        assert_eq!((mt.count, mt.total_ms, mt.me_ms, mt.them_ms), (1, 90_000, 1000, 4000), "hidden lines and the Trash excluded");
        assert_eq!(mt.starts, [d.meeting(m).unwrap().0.started_at]);

        d.create_folder("Acme", None, None, Some(m)).unwrap();
        d.delete_everything().unwrap();
        assert_eq!((count(&d), d.folders().unwrap().len(), rows(&d, "SELECT COUNT(*) FROM folder_meetings")), (0, 0, 0), "delete everything clears both");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn fts_queries_are_safe() {
        assert_eq!(fts_query("hello wor"), "\"hello\"* \"wor\"*");
        assert_eq!(fts_query("\"; DROP TABLE"), "\"DROP\"* \"TABLE\"*");
        assert_eq!(fts_query("   "), "");
    }
}
