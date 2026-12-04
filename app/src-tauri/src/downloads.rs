//! Model downloads (P2.2): one-at-a-time queue, resumable HTTP Range downloads, SHA-256 checks,
//! safe unpacking, and an allowlist of hosts that Settings shows word for word (FR-39).
use crate::catalog::Entry;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

/// Every host Bingsu may contact, and why. Network code checks this list; Settings shows it.
pub const ALLOWED_HOSTS: &[(&str, &str)] = &[
    ("github.com", "Model downloads from sherpa-onnx's releases"),
    ("*.githubusercontent.com", "GitHub's file storage, where those downloads come from"),
    ("huggingface.co", "Pocket TTS voice clips you download"),
    ("*.hf.co", "Hugging Face's file storage for those clips"),
    ("*.huggingface.co", "Hugging Face's file storage for notes models you download"),
];

pub fn host_allowed(host: &str) -> bool {
    ALLOWED_HOSTS.iter().any(|(pattern, _)| match pattern.strip_prefix("*.") {
        Some(suffix) => host.ends_with(&format!(".{suffix}")),
        None => host == *pattern,
    })
}

const RUN: u8 = 0;
const PAUSE: u8 = 1;
const CANCEL: u8 = 2;
/// Space kept free on top of the download (PRD P2.2).
const SPARE_BYTES: u64 = 2_000_000_000;
const MAX_RETRIES: u32 = 5;

#[derive(Clone, Debug, Serialize)]
pub struct Progress {
    pub id: String,
    /// queued, downloading, verifying, unpacking, done, paused, cancelled, error
    pub state: &'static str,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Done,
    Paused,
    Cancelled,
}

/// Builds a client whose redirects can only go to allowed hosts. The 45 s timeout applies to every
/// read, so it doubles as the stall watchdog.
pub fn client(allow: fn(&str) -> bool) -> Result<reqwest::blocking::Client, String> {
    reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if !url_ok(attempt.url(), allow) {
                attempt.error("redirect to a host Bingsu doesn't use")
            } else if attempt.previous().len() > 8 {
                attempt.stop()
            } else {
                attempt.follow()
            }
        }))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(45))
        .user_agent(concat!("Bingsu/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

/// An allowed host over HTTPS. Plain HTTP only to 127.0.0.1, which the offline tests serve from;
/// four Whisper entries have no SHA-256, so TLS is all that guards them (SECURITY.md S6).
fn url_ok(url: &reqwest::Url, allow: fn(&str) -> bool) -> bool {
    let host = url.host_str().unwrap_or("");
    allow(host) && (url.scheme() == "https" || (url.scheme() == "http" && host == "127.0.0.1"))
}

fn check_url(url: &str, allow: fn(&str) -> bool) -> Result<(), String> {
    let parsed = reqwest::Url::parse(url).map_err(|e| e.to_string())?;
    if url_ok(&parsed, allow) {
        return Ok(());
    }
    Err(format!("Bingsu doesn't download from {}.", parsed.host_str().unwrap_or("that address")))
}

fn gb(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

enum Fetch {
    Complete,
    Paused,
    Cancelled,
}

struct Retryable(String);

/// Downloads one catalog entry into `models/<id>`, resuming from `<id>.partial`.
pub fn download(
    entry: &Entry,
    models: &Path,
    control: &AtomicU8,
    allow: fn(&str) -> bool,
    on_progress: &dyn Fn(Progress),
) -> Result<Outcome, String> {
    let id = entry.id.as_str();
    let final_dir = models.join(id);
    let ok_file = models.join(format!("{id}.ok"));
    if final_dir.is_dir() && ok_file.exists() {
        return Ok(Outcome::Done);
    }
    fs::create_dir_all(models).map_err(|e| e.to_string())?;
    check_url(&entry.url, allow)?;
    let partial = models.join(format!("{id}.partial"));
    let have = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
    let need = entry.bytes.saturating_sub(have) + SPARE_BYTES;
    if let Ok(free) = fs4::available_space(models)
        && free < need {
            return Err(format!("Needs {} more free space.", gb(need - free)));
        }

    let http = client(allow)?;
    let mut retries = 0;
    loop {
        match fetch(&http, entry, &partial, control, on_progress) {
            Ok(Fetch::Complete) => break,
            Ok(Fetch::Paused) => return Ok(Outcome::Paused),
            Ok(Fetch::Cancelled) => {
                let _ = fs::remove_file(&partial);
                return Ok(Outcome::Cancelled);
            }
            Err(Retryable(e)) if retries < MAX_RETRIES => {
                retries += 1;
                log::warn!("download {id}: {e}; retry {retries} of {MAX_RETRIES}");
                std::thread::sleep(Duration::from_secs(2 * retries as u64));
            }
            Err(Retryable(e)) => return Err(format!("The download stopped: {e}")),
        }
    }

    let report = |state| on_progress(Progress { id: id.into(), state, done: entry.bytes, total: entry.bytes, error: None });
    report("verifying");
    let len = fs::metadata(&partial).map(|m| m.len()).unwrap_or(0);
    if len != entry.bytes {
        let _ = fs::remove_file(&partial);
        return Err(format!("The download was the wrong size ({len} of {} bytes). Try again.", entry.bytes));
    }
    let hash = sha256_file(&partial)?;
    if let Some(expected) = &entry.sha256
        && !hash.eq_ignore_ascii_case(expected) {
            let _ = fs::remove_file(&partial);
            return Err("The download was damaged (its checksum didn't match). Try again.".into());
        }

    report("unpacking");
    unpack(&partial, models, entry)?;
    for step in &entry.copy {
        let to = final_dir.join(&step.to);
        if !to.exists() {
            if let Some(parent) = to.parent() {
                fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            fs::copy(final_dir.join(&step.from), &to).map_err(|e| format!("Couldn't copy {}: {e}", step.from))?;
        }
    }
    for extra in &entry.extras {
        fetch_small(&http, &extra.url, &extra.sha256, &final_dir.join(&extra.path), allow)?;
    }
    fs::write(&ok_file, &hash).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&partial);
    Ok(Outcome::Done)
}

fn fetch(
    http: &reqwest::blocking::Client,
    entry: &Entry,
    partial: &Path,
    control: &AtomicU8,
    on_progress: &dyn Fn(Progress),
) -> Result<Fetch, Retryable> {
    let total = entry.bytes;
    let mut have = fs::metadata(partial).map(|m| m.len()).unwrap_or(0);
    if have > total {
        let _ = fs::remove_file(partial);
        have = 0;
    }
    if have == total {
        return Ok(Fetch::Complete);
    }
    let mut request = http.get(&entry.url);
    if have > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut response = request.send().map_err(|e| Retryable(e.to_string()))?;
    let status = response.status();
    let mut file = if status == reqwest::StatusCode::PARTIAL_CONTENT {
        OpenOptions::new().append(true).open(partial)
    } else if status.is_success() {
        have = 0; // the server ignored the range: start over
        File::create(partial)
    } else {
        return Err(Retryable(format!("the server answered {status}")));
    }
    .map_err(|e| Retryable(e.to_string()))?;

    let emit = |done: u64| on_progress(Progress { id: entry.id.clone(), state: "downloading", done, total, error: None });
    emit(have);
    let mut last_pct = have * 100 / total.max(1);
    let mut last_emit = Instant::now();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match control.load(Ordering::Relaxed) {
            PAUSE => return Ok(Fetch::Paused),
            CANCEL => return Ok(Fetch::Cancelled),
            _ => {}
        }
        let n = response.read(&mut buf).map_err(|e| Retryable(e.to_string()))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| Retryable(e.to_string()))?;
        have += n as u64;
        // Progress only moves forward and updates on whole percents.
        let pct = have * 100 / total.max(1);
        if pct != last_pct || last_emit.elapsed() > Duration::from_secs(1) {
            last_pct = pct;
            last_emit = Instant::now();
            emit(have);
        }
    }
    file.flush().map_err(|e| Retryable(e.to_string()))?;
    if have < total {
        return Err(Retryable(format!("the connection closed at {have} of {total} bytes")));
    }
    Ok(Fetch::Complete)
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut reader = BufReader::new(File::open(path).map_err(|e| e.to_string())?);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = reader.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// Unpacks `<id>.partial` into `models/<id>`: .tar.bz2, .tar.gz and .zip archives are unpacked (tar's
/// `unpack` and zip's `extract` both refuse entries that would land outside the folder); anything
/// else, like a .gguf, is moved in as one file.
fn unpack(archive: &Path, models: &Path, entry: &Entry) -> Result<(), String> {
    let tmp = models.join(format!(".{}.unpack", entry.id));
    let _ = fs::remove_dir_all(&tmp);
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let file = BufReader::new(File::open(archive).map_err(|e| e.to_string())?);
    let url = entry.url.to_lowercase();
    let unpacked = if url.ends_with(".tar.bz2") {
        tar::Archive::new(bzip2::read::BzDecoder::new(file)).unpack(&tmp)
    } else if url.ends_with(".tar.gz") || url.ends_with(".tgz") {
        tar::Archive::new(flate2::read::GzDecoder::new(file)).unpack(&tmp)
    } else if url.ends_with(".zip") {
        zip::ZipArchive::new(file).and_then(|mut z| z.extract(&tmp)).map_err(std::io::Error::other)
    } else {
        drop(file);
        let name = entry.url.rsplit('/').next().unwrap_or("model.bin");
        fs::rename(archive, tmp.join(name))
    };
    unpacked.map_err(|e| format!("Couldn't unpack the download: {e}"))?;
    let inner = tmp.join(&entry.archive_dir);
    let src = if inner.is_dir() {
        inner
    } else {
        // One folder with another name, or loose files.
        let dirs: Vec<PathBuf> = fs::read_dir(&tmp)
            .map_err(|e| e.to_string())?
            .filter_map(|e| e.ok().map(|e| e.path()))
            .collect();
        if dirs.len() == 1 && dirs[0].is_dir() { dirs[0].clone() } else { tmp.clone() }
    };
    let final_dir = models.join(&entry.id);
    let _ = fs::remove_dir_all(&final_dir);
    fs::rename(&src, &final_dir).map_err(|e| format!("Couldn't move the model into place: {e}"))?;
    let _ = fs::remove_dir_all(&tmp);
    Ok(())
}

fn fetch_small(http: &reqwest::blocking::Client, url: &str, sha256: &str, to: &Path, allow: fn(&str) -> bool) -> Result<(), String> {
    if to.exists() {
        return Ok(());
    }
    check_url(url, allow)?;
    let bytes = http
        .get(url)
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.bytes())
        .map_err(|e| format!("Couldn't download {url}: {e}"))?;
    let hash = format!("{:x}", Sha256::digest(&bytes));
    if !hash.eq_ignore_ascii_case(sha256) {
        return Err(format!("{url} didn't match its checksum."));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(to, &bytes).map_err(|e| e.to_string())
}

/// Removes a model, its marker and any partial download.
pub fn delete(models: &Path, id: &str) -> Result<(), String> {
    // `..` or `/` here would delete outside the models folder (SECURITY.md S1).
    if !crate::plain_name(id) {
        return Err(format!("{id} isn't a model."));
    }
    let _ = fs::remove_file(models.join(format!("{id}.partial")));
    let _ = fs::remove_file(models.join(format!("{id}.ok")));
    match fs::remove_dir_all(models.join(id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(format!("Couldn't delete {id}: {e}")),
        _ => Ok(()),
    }
}

pub fn dir_size(path: &Path) -> u64 {
    fs::read_dir(path)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .map(|e| match e.metadata() {
                    Ok(m) if m.is_dir() => dir_size(&e.path()),
                    Ok(m) => m.len(),
                    Err(_) => 0,
                })
                .sum()
        })
        .unwrap_or(0)
}

/// Downloads to pick up again at launch: every catalog model with a `<id>.partial` file, and how far it
/// got. A quit mid-download leaves one; Cancel and Delete remove it, so a cancelled download never comes
/// back (Yogurt #45).
pub fn unfinished(models: &Path) -> Vec<(&'static str, u64)> {
    crate::catalog::catalog().models.iter()
        .filter_map(|e| fs::metadata(models.join(format!("{}.partial", e.id))).ok().map(|m| (e.id.as_str(), m.len())))
        .collect()
}

/// The one-at-a-time download queue. A worker thread waits for ids and downloads them in order.
pub struct Queue {
    state: Mutex<QueueState>,
    wake: Condvar,
}

#[derive(Default)]
struct QueueState {
    pending: VecDeque<String>,
    active: Option<(String, Arc<AtomicU8>)>,
    status: HashMap<String, Progress>,
}

impl Queue {
    pub fn new() -> Arc<Self> {
        Arc::new(Self { state: Mutex::new(QueueState::default()), wake: Condvar::new() })
    }

    /// Starts the worker. `emit` reports progress. What's unfinished is the `.partial` files themselves
    /// (see `unfinished`), so nothing else needs saving.
    pub fn start(self: &Arc<Self>, models: PathBuf, emit: impl Fn(&Progress) + Send + 'static) {
        let queue = self.clone();
        std::thread::spawn(move || loop {
            let (id, control) = {
                let mut s = queue.state.lock().unwrap();
                while s.pending.is_empty() {
                    s = queue.wake.wait(s).unwrap();
                }
                let id = s.pending.pop_front().unwrap();
                let control = Arc::new(AtomicU8::new(RUN));
                s.active = Some((id.clone(), control.clone()));
                (id, control)
            };
            let set = |p: Progress| {
                emit(&p);
                queue.state.lock().unwrap().status.insert(p.id.clone(), p);
            };
            let result = match crate::catalog::find(&id) {
                Some(entry) => {
                    log::info!("download {id}: start ({} bytes)", entry.bytes);
                    download(entry, &models, &control, host_allowed, &|p| set(p))
                }
                None => Err(format!("{id} isn't in the catalog.")),
            };
            let total = crate::catalog::find(&id).map_or(0, |e| e.bytes);
            let (state, error) = match result {
                Ok(Outcome::Done) => ("done", None),
                Ok(Outcome::Paused) => ("paused", None),
                Ok(Outcome::Cancelled) => ("cancelled", None),
                Err(e) => {
                    log::warn!("download {id}: {e}");
                    ("error", Some(e))
                }
            };
            let done = if state == "done" {
                total
            } else {
                fs::metadata(models.join(format!("{id}.partial"))).map(|m| m.len()).unwrap_or(0)
            };
            set(Progress { id: id.clone(), state, done, total, error });
            queue.state.lock().unwrap().active = None;
        });
    }

    pub fn enqueue(&self, id: &str, total: u64, done: u64) {
        let mut s = self.state.lock().unwrap();
        let busy = s.active.as_ref().is_some_and(|(a, _)| a == id) || s.pending.iter().any(|p| p == id);
        if busy {
            return;
        }
        s.pending.push_back(id.to_string());
        s.status.insert(id.into(), Progress { id: id.into(), state: "queued", done, total, error: None });
        self.wake.notify_one();
    }

    fn signal(&self, id: &str, flag: u8, state: &'static str) -> Option<Progress> {
        let mut s = self.state.lock().unwrap();
        if let Some((active, control)) = &s.active
            && active == id {
                control.store(flag, Ordering::Relaxed);
                return None;
            }
        s.pending.retain(|p| p != id);
        let p = s.status.get(id).cloned().map(|mut p| {
            p.state = state;
            p
        })?;
        s.status.insert(id.into(), p.clone());
        Some(p)
    }

    /// Returns the new status when the id wasn't the active download (the worker reports that one).
    pub fn pause(&self, id: &str) -> Option<Progress> {
        self.signal(id, PAUSE, "paused")
    }

    pub fn cancel(&self, id: &str) -> Option<Progress> {
        self.signal(id, CANCEL, "cancelled")
    }

    pub fn statuses(&self) -> Vec<Progress> {
        self.state.lock().unwrap().status.values().cloned().collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::{Entry, Role};
    use std::net::TcpListener;

    #[test]
    fn unfinished_downloads_are_the_partial_files() {
        let models = std::env::temp_dir().join(format!("bingsu-unfinished-{}", std::process::id()));
        fs::create_dir_all(&models).unwrap();
        fs::write(models.join("moonshine-base-en.partial"), vec![0u8; 1234]).unwrap();
        fs::write(models.join("not-in-the-catalog.partial"), b"x").unwrap();
        assert_eq!(unfinished(&models), vec![("moonshine-base-en", 1234)]);
        delete(&models, "moonshine-base-en").unwrap();
        assert!(unfinished(&models).is_empty(), "a deleted download doesn't come back");
        let _ = fs::remove_dir_all(&models);
    }

    #[test]
    fn hosts() {
        assert!(host_allowed("github.com"));
        assert!(host_allowed("release-assets.githubusercontent.com"));
        assert!(host_allowed("cas-bridge.xethub.hf.co"));
        assert!(!host_allowed("githubusercontent.com.evil.example"));
        assert!(!host_allowed("example.com"));
        assert!(!host_allowed("hf.co.example.com"));
    }

    /// S6: an allowed host over plain HTTP is refused, so a downgrade can't swap an unhashed model.
    #[test]
    fn https_only() {
        assert!(check_url("https://github.com/k2-fsa/x.tar.bz2", host_allowed).is_ok());
        assert!(check_url("http://github.com/k2-fsa/x.tar.bz2", host_allowed).is_err());
        assert!(check_url("ftp://github.com/x", host_allowed).is_err());
        assert!(check_url("http://127.0.0.1:9/x", localhost).is_ok(), "the offline test server");
    }

    /// S1: delete never leaves the models folder.
    #[test]
    fn delete_refuses_paths() {
        let root = tmp("delete");
        let models = root.join("models");
        fs::create_dir_all(models.join("tiny")).unwrap();
        fs::write(root.join("bingsu.db"), b"keep").unwrap();
        for id in ["..", "../models", "", ".", "/", "a/b", "..\\x"] {
            assert!(delete(&models, id).is_err(), "{id:?} should be refused");
        }
        assert!(root.join("bingsu.db").exists() && models.join("tiny").exists());
        delete(&models, "tiny").unwrap();
        assert!(!models.join("tiny").exists());
        let _ = fs::remove_dir_all(&root);
    }

    /// Archives come from a pinned URL and hash, but unpacking must still stay inside the folder:
    /// a `../` entry is refused, and a symlink entry can't be used to write outside it.
    #[test]
    fn unpack_stays_inside_the_folder() {
        let mut tar = tar::Builder::new(Vec::new());
        // tar::Builder refuses to write `..` names, so put one in the raw header by hand.
        let mut evil = tar::Header::new_old();
        evil.as_old_mut().name[..17].copy_from_slice(b"../../escaped.txt");
        evil.set_size(4);
        evil.set_mode(0o644);
        evil.set_cksum();
        tar.append(&evil, &b"evil"[..]).unwrap();
        let mut link = tar::Header::new_gnu();
        link.set_entry_type(tar::EntryType::Symlink);
        link.set_size(0);
        link.set_mode(0o777);
        tar.append_link(&mut link, "tiny-model/out", "../../..").unwrap();
        let mut file = tar::Header::new_gnu();
        file.set_size(4);
        file.set_mode(0o644);
        file.set_cksum();
        tar.append_data(&mut file, "tiny-model/out/escaped.txt", &b"evil"[..]).unwrap();
        let raw = tar.into_inner().unwrap();
        let mut bz = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        bz.write_all(&raw).unwrap();
        let body = bz.finish().unwrap();

        let root = tmp("slip");
        let models = root.join("a/b/models");
        fs::create_dir_all(&models).unwrap();
        fs::write(models.join("tiny.partial"), &body).unwrap();
        let e = entry("https://github.com/x/tiny.tar.bz2".into(), &body, None);
        let _ = unpack(&models.join("tiny.partial"), &models, &e);
        let escaped: Vec<_> = [root.join("escaped.txt"), root.join("a/escaped.txt"), root.join("a/b/escaped.txt"), models.join("escaped.txt")]
            .into_iter()
            .filter(|p| p.exists())
            .collect();
        assert!(escaped.is_empty(), "unpacking wrote outside the model folder: {escaped:?}");
        let _ = fs::remove_dir_all(&root);
    }

    /// llama.cpp's Windows engine is a .zip: it unpacks into its folder, and a `..` entry can't escape.
    #[test]
    fn zips_unpack_and_stay_inside_the_folder() {
        let zip_of = |files: &[(&str, &[u8])]| {
            let mut z = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
            for (name, body) in files {
                z.start_file(*name, zip::write::SimpleFileOptions::default()).unwrap();
                z.write_all(body).unwrap();
            }
            z.finish().unwrap().into_inner()
        };
        let root = tmp("zip");
        let models = root.join("models");
        fs::create_dir_all(&models).unwrap();
        let url = "https://github.com/x/llama-bin-win-cpu-x64.zip".to_string();

        let good = zip_of(&[("llama-server.exe", b"MZ"), ("ggml.dll", b"MZ")]);
        fs::write(models.join("tiny.partial"), &good).unwrap();
        let e = entry(url.clone(), &good, None);
        unpack(&models.join("tiny.partial"), &models, &e).unwrap();
        assert!(crate::llm::find_binary(&models.join(&e.id)).is_some(), "the engine is in its folder");

        let evil = zip_of(&[("../../escaped.txt", b"evil")]);
        fs::write(models.join("tiny.partial"), &evil).unwrap();
        let _ = unpack(&models.join("tiny.partial"), &models, &entry(url, &evil, None));
        assert!(!root.join("escaped.txt").exists() && !models.join("escaped.txt").exists(), "a zip entry escaped");
        let _ = fs::remove_dir_all(&root);
    }

    /// A tiny HTTP server that honours Range requests, for offline tests.
    fn serve(body: Vec<u8>, requests: usize) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming().take(requests) {
                let mut stream = stream.unwrap();
                let mut req = [0u8; 2048];
                let n = stream.read(&mut req).unwrap_or(0);
                let head = String::from_utf8_lossy(&req[..n]).to_lowercase();
                let from = head
                    .lines()
                    .find_map(|l| l.strip_prefix("range: bytes="))
                    .and_then(|r| r.trim_end_matches('-').trim().trim_end_matches('-').parse::<usize>().ok());
                let (status, slice) = match from {
                    Some(f) => ("206 Partial Content", &body[f..]),
                    None => ("200 OK", &body[..]),
                };
                let _ = write!(stream, "HTTP/1.1 {status}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", slice.len());
                let _ = stream.write_all(slice);
            }
        });
        format!("http://{addr}/model.tar.bz2")
    }

    fn archive() -> Vec<u8> {
        let mut tar = tar::Builder::new(Vec::new());
        for (name, data) in [("tiny-model/tokens.txt", &b"a 0\n"[..]), ("tiny-model/model.onnx", &b"fake model"[..])] {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, name, data).unwrap();
        }
        let raw = tar.into_inner().unwrap();
        let mut bz = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        bz.write_all(&raw).unwrap();
        bz.finish().unwrap()
    }

    fn entry(url: String, body: &[u8], sha: Option<String>) -> Entry {
        Entry {
            id: "tiny".into(),
            role: Role::Speech,
            name: "Tiny".into(),
            family: "moonshine".into(),
            languages: vec!["en".into()],
            description: String::new(),
            license: "MIT".into(),
            speed: "Fast".into(),
            curated: true,
            url,
            archive_dir: "tiny-model".into(),
            bytes: body.len() as u64,
            sha256: sha,
            voices: vec![],
            extras: vec![],
            copy: vec![],
            has_speed: false,
            note: None,
            min_ram_gb: None,
        }
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("bingsu-dl-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        d
    }

    fn sha(bytes: &[u8]) -> String {
        format!("{:x}", Sha256::digest(bytes))
    }

    fn localhost(h: &str) -> bool {
        h == "127.0.0.1"
    }

    #[test]
    fn downloads_verifies_and_unpacks() {
        let body = archive();
        let e = entry(serve(body.clone(), 1), &body, Some(sha(&body)));
        let models = tmp("full");
        let seen = Mutex::new(vec![]);
        let out = download(&e, &models, &AtomicU8::new(RUN), localhost, &|p| seen.lock().unwrap().push(p.state)).unwrap();
        assert_eq!(out, Outcome::Done);
        assert_eq!(fs::read(models.join("tiny/model.onnx")).unwrap(), b"fake model");
        assert!(models.join("tiny.ok").exists() && !models.join("tiny.partial").exists());
        let states = seen.lock().unwrap();
        assert!(states.contains(&"downloading") && states.contains(&"unpacking"));
        let _ = fs::remove_dir_all(&models);
    }

    #[test]
    fn resumes_from_a_partial_file() {
        let body = archive();
        let e = entry(serve(body.clone(), 1), &body, Some(sha(&body)));
        let models = tmp("resume");
        fs::create_dir_all(&models).unwrap();
        fs::write(models.join("tiny.partial"), &body[..body.len() / 2]).unwrap();
        let first = Mutex::new(None);
        download(&e, &models, &AtomicU8::new(RUN), localhost, &|p| {
            first.lock().unwrap().get_or_insert(p.done);
        })
        .unwrap();
        assert_eq!(first.lock().unwrap().unwrap(), (body.len() / 2) as u64, "should continue, not restart");
        assert!(models.join("tiny/tokens.txt").exists());
        let _ = fs::remove_dir_all(&models);
    }

    #[test]
    fn rejects_a_damaged_download() {
        let body = archive();
        let e = entry(serve(body.clone(), 1), &body, Some("0".repeat(64)));
        let models = tmp("bad");
        let err = download(&e, &models, &AtomicU8::new(RUN), localhost, &|_| {}).unwrap_err();
        assert!(err.contains("checksum"), "{err}");
        assert!(!models.join("tiny.partial").exists() && !models.join("tiny").exists());
        let _ = fs::remove_dir_all(&models);
    }

    #[test]
    fn refuses_hosts_off_the_list() {
        let body = archive();
        let e = entry("http://127.0.0.1:9/x.tar.bz2".into(), &body, None);
        let err = download(&e, &tmp("host"), &AtomicU8::new(RUN), host_allowed, &|_| {}).unwrap_err();
        assert!(err.contains("doesn't download from 127.0.0.1"), "{err}");
    }

    #[test]
    fn pause_keeps_the_partial_file() {
        let body = archive();
        let e = entry(serve(body.clone(), 1), &body, None);
        let models = tmp("pause");
        let out = download(&e, &models, &AtomicU8::new(PAUSE), localhost, &|_| {}).unwrap();
        assert_eq!(out, Outcome::Paused);
        assert!(models.join("tiny.partial").exists());
        let _ = fs::remove_dir_all(&models);
    }
}
