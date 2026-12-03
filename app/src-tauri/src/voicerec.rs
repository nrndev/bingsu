//! Notes and hotkey dictation without a length limit (P10.1): the meeting recorder with one mic
//! track. Speech is cut at each pause and transcribed while you talk, and the audio goes to a WAV as
//! it's recorded, so nothing piles up in memory and Stop only has the last phrase left to do.
use crate::meeting;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// Bingsu stops recording, keeps what it has and says why, when the disk gets this full.
pub const MIN_FREE_BYTES: u64 = 500 * 1024 * 1024;
pub const LOW_DISK: &str = "Your disk is nearly full, so Bingsu stopped recording and kept what it had. Free up some space to record more.";

pub struct VoiceRec {
    pub id: String,
    pub dir: PathBuf,
    recorder: meeting::Recorder,
    lines: Arc<Mutex<Vec<(i64, String)>>>,
    /// Any sample that wasn't exactly zero: macOS gives silence, not an error, when mic access is off.
    heard: Arc<AtomicBool>,
    pub low_disk: Arc<AtomicBool>,
}

pub struct Done {
    pub id: String,
    pub text: String,
    pub audio_secs: f32,
    pub process_ms: u64,
}

pub struct Options {
    pub vad: Option<PathBuf>,
    pub gate: f32,
    pub pause_secs: f32,
    pub source: meeting::Source,
    pub transcribe: meeting::Transcribe,
    /// The words so far, after each pause.
    pub on_text: Arc<dyn Fn(&str) + Send + Sync>,
    /// 0–1, about ten times a second.
    pub on_level: Arc<dyn Fn(f32) + Send + Sync>,
}

fn joined(lines: &[(i64, String)]) -> String {
    let mut v: Vec<&(i64, String)> = lines.iter().collect();
    v.sort_by_key(|(start, _)| *start);
    v.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join(" ")
}

/// The note's or dictation's audio file.
pub fn wav(dir: &Path) -> PathBuf {
    dir.join("note.wav")
}

pub fn start(id: String, dir: PathBuf, o: Options) -> Result<VoiceRec, String> {
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    if fs4::available_space(&dir).is_ok_and(|free| free < MIN_FREE_BYTES) {
        let _ = std::fs::remove_dir_all(&dir);
        return Err(LOW_DISK.into());
    }
    let lines: Arc<Mutex<Vec<(i64, String)>>> = Arc::new(Mutex::new(vec![]));
    let heard = Arc::new(AtomicBool::new(false));
    let low_disk = Arc::new(AtomicBool::new(false));
    let chunks = Arc::new(AtomicUsize::new(0));
    let level = {
        let (heard, low_disk, chunks, dir, on_level) = (heard.clone(), low_disk.clone(), chunks.clone(), dir.clone(), o.on_level.clone());
        Arc::new(move |rms: f32| {
            if rms > 0.0 {
                heard.store(true, Ordering::Relaxed);
            }
            on_level(crate::audio::level(rms));
            // About every 15 s, check the disk.
            if chunks.fetch_add(1, Ordering::Relaxed) % 150 == 149 && fs4::available_space(&dir).is_ok_and(|free| free < MIN_FREE_BYTES) {
                low_disk.store(true, Ordering::Relaxed);
            }
        }) as Arc<dyn Fn(f32) + Send + Sync>
    };
    let on_line: meeting::OnLine = {
        let (lines, on_text) = (lines.clone(), o.on_text.clone());
        Arc::new(move |_track: &str, start, _end, text: String| {
            let mut all = lines.lock().unwrap();
            all.push((start, text));
            on_text(&joined(&all));
        })
    };
    let settings = meeting::Settings { dir: dir.clone(), vad: o.vad, gate: o.gate, pause_secs: o.pause_secs, live: true, level: Some(level) };
    let tracks = vec![meeting::Track { name: "note", source: o.source }];
    let recorder = meeting::Recorder::start(settings, tracks, o.transcribe, on_line, Arc::new(|| {}))?;
    Ok(VoiceRec { id, dir, recorder, lines, heard, low_disk })
}

impl VoiceRec {
    /// Stops, transcribes the last phrase, and returns the whole text. With nothing heard, the folder
    /// is removed and the error says why.
    pub fn finish(self) -> Result<Done, String> {
        let stop = Instant::now();
        let first_error = self.recorder.errors.lock().unwrap().first().cloned();
        self.recorder.finish(&|_| {})?;
        let process_ms = stop.elapsed().as_millis() as u64;
        let audio_secs = hound::WavReader::open(wav(&self.dir)).map(|r| r.duration() as f32 / meeting::RATE as f32).unwrap_or(0.0);
        // A microphone that never worked: nothing to keep. One that stopped partway keeps what it heard.
        if let Some(e) = first_error
            && audio_secs < 0.5 {
                let _ = std::fs::remove_dir_all(&self.dir);
                return Err(e);
            }
        let text = joined(&self.lines.lock().unwrap());
        if !self.heard.load(Ordering::Relaxed) && audio_secs > 0.5 {
            let _ = std::fs::remove_dir_all(&self.dir);
            return Err(crate::MIC_BLOCKED.into());
        }
        if text.trim().is_empty() {
            let _ = std::fs::remove_dir_all(&self.dir);
            return Err(crate::NOTHING_HEARD.into());
        }
        Ok(Done { id: self.id, text, audio_secs, process_ms })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The meeting fixture, played fast, comes back as text that matches the live text, and a WAV on disk.
    #[test]
    fn a_long_recording_is_transcribed_as_it_goes() {
        let fixtures = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        let dir = std::env::temp_dir().join(format!("bingsu-voicerec-{}", std::process::id()));
        let said = Arc::new(Mutex::new(String::new()));
        let seen = said.clone();
        let o = Options {
            vad: None,
            gate: 0.004,
            pause_secs: 0.6,
            source: meeting::Source::File(fixtures.join("me.wav"), 8.0),
            // A stand-in for the speech model: one word per phrase, so the test needs no model.
            transcribe: Arc::new(|s: &[f32]| if s.len() > 1600 { "word".into() } else { String::new() }),
            on_text: Arc::new(move |t| *seen.lock().unwrap() = t.to_string()),
            on_level: Arc::new(|_| {}),
        };
        let rec = start("t1".into(), dir.clone(), o).unwrap();
        std::thread::sleep(std::time::Duration::from_secs(4));
        let done = rec.finish().unwrap();
        assert!(done.text.starts_with("word"), "{}", done.text);
        assert_eq!(done.text, *said.lock().unwrap(), "the live text and the final text agree");
        assert!(done.audio_secs > 1.0, "{}", done.audio_secs);
        assert!(wav(&dir).exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Needs the dev models (app/scripts/fetch-models.sh); skipped when they're missing. Five takes of
    /// Moonshine's sample with pauses between them, transcribed phrase by phrase while they play, give
    /// the same words as transcribing the sample in one go, five times over.
    #[test]
    fn a_long_recording_in_pieces_matches_one_go() {
        let dir = crate::models_dir_for_tests().join("moonshine-base-en");
        if !dir.exists() {
            return eprintln!("skipped: no models at {}", dir.display());
        }
        let stt = Arc::new(crate::stt::Stt::load(&dir, crate::stt::Family::Moonshine, "Moonshine base", None).expect("load"));
        let clip = sherpa_onnx::Wave::read(&dir.join("test_wavs/0.wav").to_string_lossy()).expect("wav");
        let clip = sherpa_onnx::LinearResampler::create(clip.sample_rate(), meeting::RATE as i32).expect("resampler").resample(clip.samples(), true);
        let words = |t: &str| t.to_lowercase().split_whitespace().map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_string()).filter(|w| !w.is_empty()).collect::<Vec<_>>();
        let once = words(&stt.transcribe(&clip, meeting::RATE));

        let long = std::env::temp_dir().join(format!("bingsu-long-{}.wav", std::process::id()));
        let mut w = hound::WavWriter::create(&long, hound::WavSpec { channels: 1, sample_rate: meeting::RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }).unwrap();
        for _ in 0..5 {
            for s in clip.iter().chain(std::iter::repeat_n(&0.0, meeting::RATE as usize * 3 / 2)) {
                w.write_sample((s * i16::MAX as f32) as i16).unwrap();
            }
        }
        w.finalize().unwrap();
        let secs = hound::WavReader::open(&long).unwrap().duration() as f32 / meeting::RATE as f32;

        let rec_dir = std::env::temp_dir().join(format!("bingsu-voicerec-long-{}", std::process::id()));
        let model = stt.clone();
        let o = Options {
            vad: None,
            gate: 0.004,
            pause_secs: 0.8,
            source: meeting::Source::File(long.clone(), 6.0),
            transcribe: Arc::new(move |s: &[f32]| model.transcribe(s, meeting::RATE)),
            on_text: Arc::new(|_| {}),
            on_level: Arc::new(|_| {}),
        };
        let rec = start("t3".into(), rec_dir.clone(), o).unwrap();
        // Stop once the WAV (flushed every second) holds the whole file. A fixed wait stopped too early on
        // a busy CI machine, where the file plays slower than 6x.
        let recorded = || hound::WavReader::open(wav(&rec_dir)).map_or(0.0, |r| r.duration() as f32 / meeting::RATE as f32);
        let deadline = Instant::now() + std::time::Duration::from_secs(120);
        while recorded() < secs && Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(200));
        }
        let done = rec.finish().unwrap();
        let pieces = words(&done.text);
        let expected: Vec<String> = once.iter().cloned().cycle().take(once.len() * 5).collect();
        assert_eq!(pieces, expected, "in pieces: {}", done.text);
        assert!(done.audio_secs >= secs - 0.2, "the WAV holds all {secs:.1} s: {:.1}", done.audio_secs);
        let _ = std::fs::remove_dir_all(rec_dir);
        let _ = std::fs::remove_file(long);
    }

    #[test]
    fn silence_is_nothing_heard_and_leaves_no_folder() {
        let dir = std::env::temp_dir().join(format!("bingsu-voicerec-quiet-{}", std::process::id()));
        let silent = dir.with_extension("wav");
        let mut w = hound::WavWriter::create(&silent, hound::WavSpec { channels: 1, sample_rate: 16000, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }).unwrap();
        for _ in 0..16000 { w.write_sample(0i16).unwrap(); }
        w.finalize().unwrap();
        let o = Options {
            vad: None, gate: 0.004, pause_secs: 0.6,
            source: meeting::Source::File(silent.clone(), 8.0),
            transcribe: Arc::new(|_| "x".into()),
            on_text: Arc::new(|_| {}), on_level: Arc::new(|_| {}),
        };
        let rec = start("t2".into(), dir.clone(), o).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(600));
        assert!(rec.finish().is_err());
        assert!(!dir.exists());
        let _ = std::fs::remove_file(silent);
    }
}
