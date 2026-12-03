//! Meeting capture (Phase 6): two tracks (your mic as "me", the computer's sound as "them"), each
//! written to a 16 kHz WAV that's flushed every second, split into speech segments, and transcribed
//! by one worker thread.
use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

pub const RATE: u32 = 16_000;

/// cpal records "what the Mac plays" only from an output-only device. Given headphones that also have
/// a microphone (AirPods, a USB headset) it opens that microphone instead, so "Them" would be your own
/// voice (Yogurt #23). Until Bingsu has its own tap, it says so rather than record the wrong thing.
pub const HEADSET: &str = "Bingsu can't record the call's sound while headphones with a microphone are the output yet. The Mac's speakers or wired headphones work.";
const FRAME: usize = 480; // 30 ms at 16 kHz
const PREROLL_FRAMES: usize = 10; // 300 ms kept before speech starts
const START_FRAMES: usize = 3; // 90 ms of voice starts a segment
const MAX_SEGMENT_SECS: f32 = 15.0;
const QUEUE_CAP: usize = 16;

#[derive(Clone, Debug, PartialEq)]
pub struct Segment {
    pub start_ms: i64,
    pub end_ms: i64,
    pub samples: Vec<f32>,
}

/// Splits a 16 kHz stream into speech segments with an energy gate: a segment starts after 90 ms
/// of voice and ends after `pause_secs` of quiet or 15 s. The fallback when Silero VAD's model is
/// missing (see `Splitter`).
pub struct Segmenter {
    gate: f32,
    pause_frames: usize,
    pending: Vec<f32>,
    preroll: VecDeque<Vec<f32>>,
    current: Vec<f32>,
    in_speech: bool,
    voiced_run: usize,
    silent_run: usize,
    /// Samples consumed so far, which is the meeting clock.
    pos: u64,
    start: u64,
}

fn rms(x: &[f32]) -> f32 {
    if x.is_empty() {
        return 0.0;
    }
    (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).sqrt()
}

impl Segmenter {
    pub fn new(gate: f32, pause_secs: f32) -> Self {
        Self {
            gate,
            pause_frames: ((pause_secs * RATE as f32) as usize / FRAME).max(5),
            pending: vec![],
            preroll: VecDeque::new(),
            current: vec![],
            in_speech: false,
            voiced_run: 0,
            silent_run: 0,
            pos: 0,
            start: 0,
        }
    }

    fn ms(samples: u64) -> i64 {
        (samples * 1000 / RATE as u64) as i64
    }

    fn close(&mut self) -> Option<Segment> {
        self.in_speech = false;
        self.preroll.clear();
        // Drop most of the trailing silence, keeping 150 ms.
        let keep_tail = FRAME * 5;
        let trim = (self.silent_run * FRAME).saturating_sub(keep_tail).min(self.current.len());
        let samples = std::mem::take(&mut self.current);
        let samples = samples[..samples.len() - trim].to_vec();
        self.silent_run = 0;
        let end = self.start + samples.len() as u64;
        Some(Segment { start_ms: Self::ms(self.start), end_ms: Self::ms(end), samples })
    }

    pub fn push(&mut self, samples: &[f32]) -> Vec<Segment> {
        let mut out = vec![];
        self.pending.extend_from_slice(samples);
        let max = (MAX_SEGMENT_SECS * RATE as f32) as usize;
        while self.pending.len() >= FRAME {
            let frame: Vec<f32> = self.pending.drain(..FRAME).collect();
            let voiced = rms(&frame) > self.gate;
            let frame_start = self.pos;
            self.pos += FRAME as u64;
            if self.in_speech {
                self.current.extend_from_slice(&frame);
                self.silent_run = if voiced { 0 } else { self.silent_run + 1 };
                if self.silent_run >= self.pause_frames || self.current.len() >= max {
                    out.extend(self.close());
                }
            } else {
                self.voiced_run = if voiced { self.voiced_run + 1 } else { 0 };
                self.preroll.push_back(frame);
                if self.preroll.len() > PREROLL_FRAMES {
                    self.preroll.pop_front();
                }
                if self.voiced_run >= START_FRAMES {
                    self.in_speech = true;
                    self.voiced_run = 0;
                    self.silent_run = 0;
                    self.start = frame_start + FRAME as u64 - (self.preroll.len() * FRAME) as u64;
                    self.current = self.preroll.drain(..).flatten().collect();
                }
            }
        }
        out
    }

    pub fn flush(&mut self) -> Option<Segment> {
        if self.in_speech && !self.current.is_empty() { self.close() } else { None }
    }
}

/// P6.6: a "me" line of 8+ words that's mostly words "them" said within ±1.5 s is your speakers
/// leaking into your mic. Hide it (never delete), and never hide short replies.
pub fn is_echo(me_text: &str, me_start: i64, me_end: i64, them: &[(i64, i64, String)]) -> bool {
    let words = crate::stt::words(me_text);
    if words.len() < 8 {
        return false;
    }
    let nearby: HashSet<String> = them
        .iter()
        .filter(|(s, e, _)| *e >= me_start - 1500 && *s <= me_end + 1500)
        .flat_map(|(_, _, t)| crate::stt::words(t))
        .collect();
    let shared = words.iter().filter(|w| nearby.contains(*w)).count();
    shared * 10 >= words.len() * 6
}

/// A bounded queue that drops the oldest segment when full (P6.4), so the live transcript can
/// fall behind without the recorder ever blocking. The WAVs still hold everything.
pub struct SegmentQueue {
    q: Mutex<VecDeque<(&'static str, Segment)>>,
    cv: Condvar,
    closed: AtomicBool,
    /// Where the dropped segments were, so Finish can transcribe them from the WAVs (Yogurt #101).
    skipped: Mutex<Vec<(&'static str, i64, i64)>>,
}

impl SegmentQueue {
    pub fn new() -> Arc<Self> {
        Arc::new(Self { q: Mutex::new(VecDeque::new()), cv: Condvar::new(), closed: AtomicBool::new(false), skipped: Mutex::new(vec![]) })
    }
    /// Returns true when an old segment had to be dropped.
    pub fn push(&self, track: &'static str, seg: Segment) -> bool {
        let mut q = self.q.lock().unwrap();
        let dropped = q.len() >= QUEUE_CAP;
        if dropped && let Some((t, old)) = q.pop_front() {
            self.skipped.lock().unwrap().push((t, old.start_ms, old.end_ms));
        }
        q.push_back((track, seg));
        self.cv.notify_one();
        dropped
    }
    pub fn pop(&self) -> Option<(&'static str, Segment)> {
        let mut q = self.q.lock().unwrap();
        loop {
            if let Some(item) = q.pop_front() {
                return Some(item);
            }
            if self.closed.load(Ordering::SeqCst) {
                return None;
            }
            q = self.cv.wait_timeout(q, Duration::from_millis(200)).unwrap().0;
        }
    }
    pub fn take_skipped(&self) -> Vec<(&'static str, i64, i64)> {
        std::mem::take(&mut *self.skipped.lock().unwrap())
    }
    pub fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.cv.notify_all();
    }
}

/// Splits a track into phrases: Silero VAD when its model is there, else the energy gate.
pub enum Splitter {
    Silero(crate::vad::Vad),
    Energy(Segmenter),
}

impl Splitter {
    pub fn new(vad: Option<&Path>, gate: f32, pause_secs: f32) -> Self {
        match vad.and_then(|m| crate::vad::Vad::new(m, pause_secs)) {
            Some(v) => Self::Silero(v),
            None => Self::Energy(Segmenter::new(gate, pause_secs)),
        }
    }
    pub fn push(&mut self, samples: &[f32]) -> Vec<Segment> {
        match self {
            Self::Silero(v) => v.push(samples),
            Self::Energy(s) => s.push(samples),
        }
    }
    pub fn flush(&mut self) -> Vec<Segment> {
        match self {
            Self::Silero(v) => v.flush(),
            Self::Energy(s) => s.flush().into_iter().collect(),
        }
    }
}

/// Where a track's audio comes from.
#[derive(Clone, Debug)]
pub enum Source {
    Mic(Option<String>),
    System,
    /// A WAV played in real time (`speed` times faster), for tests and demos (P6.9).
    File(PathBuf, f32),
}

pub struct Track {
    pub name: &'static str,
    pub source: Source,
}

/// Opens a source on the current thread and calls `on_chunk(samples, rate)` with mono chunks until
/// `stop`. Device handles aren't Send, so this whole function runs on the track's own thread.
pub(crate) fn capture(source: &Source, stop: &AtomicBool, on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    match source {
        Source::File(path, speed) => {
            let wave = sherpa_onnx::Wave::read(&path.to_string_lossy()).ok_or_else(|| format!("Couldn't read {}", path.display()))?;
            let rate = wave.sample_rate() as u32;
            let chunk = (rate / 10) as usize;
            for c in wave.samples().chunks(chunk) {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                on_chunk(c, rate);
                thread::sleep(Duration::from_secs_f32(0.1 / speed.max(0.1)));
            }
            // Then silence, like a quiet room, until the meeting ends.
            let silence = vec![0.0; chunk];
            while !stop.load(Ordering::Relaxed) {
                on_chunk(&silence, rate);
                thread::sleep(Duration::from_secs_f32(0.1 / speed.max(0.1)));
            }
            Ok(())
        }
        Source::Mic(device) => {
            use rodio::Source as _;
            let builder = rodio::microphone::MicrophoneBuilder::new();
            let chosen = device.clone().and_then(|name| rodio::microphone::available_inputs().ok()?.into_iter().find(|i| i.to_string() == name));
            let mic = match chosen {
                Some(input) => builder.device(input),
                None => builder.default_device(),
            }
            .map_err(|_| crate::audio::NO_MIC.to_string())?
            .default_config()
            .map_err(|e| e.to_string())?
            .open_stream()
            .map_err(|e| e.to_string())?;
            let channels = mic.channels().get() as usize;
            let rate = mic.sample_rate().get();
            let mut buf = Vec::with_capacity(rate as usize / 10 * channels);
            for s in mic {
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                buf.push(s);
                if buf.len() >= rate as usize / 10 * channels {
                    on_chunk(&crate::audio::to_mono(&buf, channels), rate);
                    buf.clear();
                }
            }
            Ok(())
        }
        Source::System => system_audio(stop, on_chunk),
    }
}

/// The computer's sound on the Mac: Bingsu's own Core Audio tap, else cpal's tap of the output device.
#[cfg(target_os = "macos")]
fn system_audio(stop: &AtomicBool, on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    use rodio::cpal::traits::{DeviceTrait, HostTrait};
    // On macOS 14.6+ cpal records the output device through a Core Audio tap.
    let host = rodio::cpal::default_host();
    // Bingsu's own tap first: any output, headsets included, and output can change mid-call.
    let own = crate::tap::CallTap::new().inspect_err(|e| log::warn!("call tap: {e}")).ok();
    let found = own.as_ref().and_then(|t| host.input_devices().ok()?.find(|d| d.to_string() == t.name));
    let (device, config) = match found {
        Some(device) => {
            let config = device.default_input_config().map_err(|e| format!("Can't record the computer's sound: {e}"))?;
            (device, config)
        }
        // cpal's own tap, for an output-only device: it would open a headset's microphone instead.
        None => {
            let device = host.default_output_device().ok_or("No speakers or headphones to record from.")?;
            if device.supported_input_configs().map(|mut c| c.next().is_some()).unwrap_or(false) {
                return Err(HEADSET.into());
            }
            // An output-only device has no input config ("Unknown property"); the tap takes the output's.
            let config = device.default_output_config().map_err(|e| format!("Can't record the computer's sound: {e}"))?;
            (device, config)
        }
    };
    let _tap = own; // the tap lives as long as the stream
    cpal_loop(device, config, stop, on_chunk)
}

/// Records `device` as an input until `stop`, in mono chunks. On Windows an output device gives its loopback.
#[cfg(any(target_os = "macos", windows))]
fn cpal_loop(device: rodio::cpal::Device, config: rodio::cpal::SupportedStreamConfig, stop: &AtomicBool, on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    use rodio::cpal::traits::{DeviceTrait, StreamTrait};
    let channels = config.channels() as usize;
    let rate = config.sample_rate();
    let (tx, rx) = std::sync::mpsc::channel::<Vec<f32>>();
    // A rate change or a vanished device pauses the stream for good: end, so the track reopens it.
    let failed = Arc::new(AtomicBool::new(false));
    let flag = failed.clone();
    let stream = device
        .build_input_stream::<f32, _, _>(
            config.into(),
            move |data: &[f32], _| {
                let _ = tx.send(crate::audio::to_mono(data, channels));
            },
            move |e| {
                log::warn!("system audio: {e}");
                flag.store(true, Ordering::Relaxed);
            },
            None,
        )
        .map_err(|e| format!("Can't record the computer's sound: {e}"))?;
    stream.play().map_err(|e| e.to_string())?;
    while !stop.load(Ordering::Relaxed) {
        if failed.load(Ordering::Relaxed) {
            return Err("The computer's sound stopped recording.".into());
        }
        if let Ok(chunk) = rx.recv_timeout(Duration::from_millis(200)) {
            on_chunk(&chunk, rate);
        }
    }
    drop(stream);
    Ok(())
}

/// The computer's sound on Windows: WASAPI loopback, which cpal opens when an input stream is built on
/// an output device. It follows the default output when the stream is reopened.
// ponytail: Bingsu's own Read aloud is in this track too; process-loopback exclusion (Windows 10 2004+) if it matters.
#[cfg(windows)]
fn system_audio(stop: &AtomicBool, on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    use rodio::cpal::traits::{DeviceTrait, HostTrait};
    let device = rodio::cpal::default_host().default_output_device().ok_or("No speakers or headphones to record from.")?;
    let config = device.default_output_config().map_err(|e| format!("Can't record the computer's sound: {e}"))?;
    cpal_loop(device, config, stop, on_chunk)
}

/// The computer's sound on Linux: PulseAudio's (or PipeWire's) monitor of the default output.
// ponytail: Bingsu's own Read aloud is in this track too, as on Windows.
#[cfg(target_os = "linux")]
fn system_audio(stop: &AtomicBool, on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    use libpulse_binding::sample::{Format, Spec};
    use libpulse_binding::stream::Direction;
    use libpulse_simple_binding::Simple;
    const RATE: u32 = 48_000;
    let spec = Spec { format: Format::FLOAT32NE, channels: 2, rate: RATE };
    let pulse = Simple::new(None, "Bingsu", Direction::Record, Some("@DEFAULT_MONITOR@"), "The call's sound", &spec, None, None)
        .map_err(|e| format!("Can't record the computer's sound: {e}"))?;
    let mut bytes = vec![0u8; RATE as usize / 10 * 2 * 4]; // 100 ms of stereo f32
    while !stop.load(Ordering::Relaxed) {
        pulse.read(&mut bytes).map_err(|e| format!("The computer's sound stopped recording ({e})."))?;
        let samples: Vec<f32> = bytes.as_chunks::<4>().0.iter().map(|b| f32::from_ne_bytes(*b)).collect();
        on_chunk(&crate::audio::to_mono(&samples, 2), RATE);
    }
    Ok(())
}

#[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
fn system_audio(_stop: &AtomicBool, _on_chunk: &mut dyn FnMut(&[f32], u32)) -> Result<(), String> {
    Err("Recording the computer's sound isn't available on this system.".into())
}

/// Samples of silence to write before `incoming` new ones: only after a stall of 300 ms or more, and
/// only up to where the meeting clock says this track should be. Ordinary jitter and clock drift are
/// left alone, so nothing is cut into running speech.
fn silence_due(elapsed: Duration, written: u64, incoming: usize, since_last: Duration) -> usize {
    if since_last < Duration::from_millis(300) {
        return 0;
    }
    let due = (elapsed.as_secs_f64() * RATE as f64) as u64;
    due.saturating_sub(written + incoming as u64) as usize
}

/// What the person sees while a live track is down; it goes away once audio flows again.
fn trouble(source: &Source, result: &Result<(), String>) -> String {
    match (source, result) {
        (Source::System, Err(e)) if e == HEADSET => format!("{HEADSET} Your side is still being recorded."),
        (Source::System, _) => "The call's sound stopped recording. Bingsu is trying again, and your side is still being recorded.".into(),
        (_, Err(e)) => format!("Your microphone isn't working ({e}). Bingsu keeps trying."),
        (_, Ok(())) => "Your microphone stopped. Bingsu is trying it again.".into(),
    }
}

pub struct Settings {
    pub dir: PathBuf,
    /// Silero VAD (P4.5); without it, the energy gate splits speech.
    pub vad: Option<PathBuf>,
    pub gate: f32,
    pub pause_secs: f32,
    /// False on slow machines: record now, transcribe after (P6.5).
    pub live: bool,
    /// Each chunk's loudness (RMS), about ten times a second: notes' level meter (P10.1).
    pub level: Option<Arc<dyn Fn(f32) + Send + Sync>>,
}

pub type Transcribe = Arc<dyn Fn(&[f32]) -> String + Send + Sync>;
pub type OnLine = Arc<dyn Fn(&str, i64, i64, String) + Send + Sync>;

pub struct Recorder {
    stop: Arc<AtomicBool>,
    pub paused: Arc<AtomicBool>,
    tracks: Vec<JoinHandle<Result<(), String>>>,
    worker: JoinHandle<()>,
    queue: Arc<SegmentQueue>,
    pub started: Instant,
    settings: Settings,
    transcribe: Transcribe,
    on_line: OnLine,
    /// A track that couldn't start (e.g. no system-audio permission) reports here.
    pub errors: Arc<Mutex<Vec<String>>>,
}

fn wav_spec() -> hound::WavSpec {
    hound::WavSpec { channels: 1, sample_rate: RATE, bits_per_sample: 16, sample_format: hound::SampleFormat::Int }
}

impl Recorder {
    pub fn start(settings: Settings, tracks: Vec<Track>, transcribe: Transcribe, on_line: OnLine, on_behind: Arc<dyn Fn() + Send + Sync>) -> Result<Self, String> {
        std::fs::create_dir_all(&settings.dir).map_err(|e| e.to_string())?;
        let stop = Arc::new(AtomicBool::new(false));
        let paused = Arc::new(AtomicBool::new(false));
        let queue = SegmentQueue::new();
        let errors = Arc::new(Mutex::new(vec![]));
        let mut handles = vec![];
        for track in tracks {
            let (stop, paused, queue, errors, on_behind) = (stop.clone(), paused.clone(), queue.clone(), errors.clone(), on_behind.clone());
            let path = settings.dir.join(format!("{}.wav", track.name));
            let (gate, pause_secs, live, vad, level) = (settings.gate, settings.pause_secs, settings.live, settings.vad.clone(), settings.level.clone());
            handles.push(thread::spawn(move || {
                let mut writer = hound::WavWriter::create(&path, wav_spec()).map_err(|e| e.to_string())?;
                let mut seg = Splitter::new(vad.as_deref(), gate, pause_secs);
                let mut resampler: Option<(u32, sherpa_onnx::LinearResampler)> = None;
                let mut last_flush = Instant::now();
                let name = track.name;
                // A live device that stops (unplugged, a rate change, a failed start) is opened again
                // until Finish (Yogurt #26, #27); a file is read once.
                let retry = matches!(track.source, Source::Mic(_) | Source::System);
                let (started, mut written, mut last_chunk) = (Instant::now(), 0u64, Instant::now());
                let mut said: Option<String> = None;
                let mut tries = 0usize;
                let result = loop {
                let result = capture(&track.source, &stop, &mut |chunk, rate| {
                    let mut samples = if rate == RATE {
                        chunk.to_vec()
                    } else {
                        if resampler.as_ref().is_none_or(|(r, _)| *r != rate) {
                            resampler = sherpa_onnx::LinearResampler::create(rate as i32, RATE as i32).map(|x| (rate, x));
                        }
                        resampler.as_ref().map(|(_, r)| r.resample(chunk, false)).unwrap_or_default()
                    };
                    if let Some(level) = &level {
                        level(crate::audio::rms(&samples));
                    }
                    if let Some(msg) = said.take() {
                        errors.lock().unwrap().retain(|e| *e != msg); // working again
                    }
                    // After a gap (a reopened device, a tap that only runs while something plays), fill
                    // it with silence so this track stays on the meeting clock.
                    let gap = silence_due(started.elapsed(), written, samples.len(), last_chunk.elapsed());
                    last_chunk = Instant::now();
                    if gap > 0 {
                        let quiet = vec![0.0f32; RATE as usize];
                        let mut left = gap;
                        while left > 0 {
                            let n = left.min(quiet.len());
                            for _ in 0..n {
                                let _ = writer.write_sample(0i16);
                            }
                            if live {
                                for s in seg.push(&quiet[..n]) {
                                    queue.push(name, s);
                                }
                            }
                            left -= n;
                        }
                        written += gap as u64;
                    }
                    written += samples.len() as u64;
                    // Paused: keep writing silence so both tracks stay on the meeting clock.
                    if paused.load(Ordering::Relaxed) {
                        samples.iter_mut().for_each(|s| *s = 0.0);
                    }
                    for s in &samples {
                        let _ = writer.write_sample((s.clamp(-1.0, 1.0) * i16::MAX as f32) as i16);
                    }
                    if last_flush.elapsed() >= Duration::from_secs(1) {
                        let _ = writer.flush(); // a crash loses at most a second
                        last_flush = Instant::now();
                    }
                    if live {
                        for s in seg.push(&samples) {
                            if queue.push(name, s) {
                                on_behind();
                            }
                        }
                    }
                });
                if stop.load(Ordering::SeqCst) || !retry {
                    break result;
                }
                let msg = trouble(&track.source, &result);
                log::warn!("track {name} stopped ({}); trying again", result.as_ref().err().map_or("ended", |e| e.as_str()));
                if said.is_none() {
                    errors.lock().unwrap().push(msg.clone());
                    said = Some(msg);
                }
                let wait = Duration::from_secs([1, 2, 4, 5][tries.min(3)]);
                tries += 1;
                let t = Instant::now();
                while t.elapsed() < wait && !stop.load(Ordering::SeqCst) {
                    thread::sleep(Duration::from_millis(100));
                }
                };
                if live {
                    for s in seg.flush() {
                        queue.push(name, s);
                    }
                }
                let _ = writer.finalize();
                if let Err(e) = &result
                    && !retry {
                        log::warn!("track {name}: {e}");
                        errors.lock().unwrap().push(e.clone());
                    }
                result
            }));
        }
        let worker = {
            let (queue, transcribe, on_line) = (queue.clone(), transcribe.clone(), on_line.clone());
            let gate = settings.gate;
            thread::spawn(move || {
                while let Some((track, seg)) = queue.pop() {
                    handle_segment(track, &seg, gate, &transcribe, &on_line);
                }
            })
        };
        Ok(Self { stop, paused, tracks: handles, worker, queue, started: Instant::now(), settings, transcribe, on_line, errors })
    }

    /// Stops both tracks, waits for the transcript to catch up, and transcribes the WAVs now if
    /// this was a record-only meeting (P6.5). `on_progress` gets 0–1 during that catch-up.
    pub fn finish(self, on_progress: &dyn Fn(f32)) -> Result<(), String> {
        self.stop.store(true, Ordering::SeqCst);
        for t in self.tracks {
            let _ = t.join();
        }
        self.queue.close();
        let _ = self.worker.join();
        let s = &self.settings;
        if !s.live {
            backfill(&s.dir, s.vad.as_deref(), s.gate, s.pause_secs, &self.transcribe, &self.on_line, on_progress)?;
        } else {
            // What live transcription skipped while it was behind, read back from the WAVs.
            let skipped = self.queue.take_skipped();
            let n = skipped.len().max(1);
            for (i, seg) in skipped_segments(&s.dir, skipped).iter().enumerate() {
                handle_segment(seg.0, &seg.1, s.gate, &self.transcribe, &self.on_line);
                on_progress((i + 1) as f32 / n as f32);
            }
        }
        Ok(())
    }
}

fn handle_segment(track: &'static str, seg: &Segment, gate: f32, transcribe: &Transcribe, on_line: &OnLine) {
    if crate::audio::voiced_ms(&seg.samples, RATE, gate) < crate::audio::MIN_VOICED_MS {
        return;
    }
    let text = transcribe(&seg.samples);
    if text.is_empty() || crate::stt::looks_like_loop(&text) {
        return;
    }
    on_line(track, seg.start_ms, seg.end_ms, text);
}

/// Transcribes a meeting's WAVs after the fact (P6.5, Yogurt's backfill).
/// The skipped stretches as segments, cut from each track's WAV, in meeting order.
fn skipped_segments(dir: &Path, mut skipped: Vec<(&'static str, i64, i64)>) -> Vec<(&'static str, Segment)> {
    skipped.sort_by_key(|s| s.1);
    let mut waves = std::collections::HashMap::new();
    skipped.into_iter().filter_map(|(track, start_ms, end_ms)| {
        let wave = waves.entry(track).or_insert_with(|| sherpa_onnx::Wave::read(&dir.join(format!("{track}.wav")).to_string_lossy()));
        let samples = wave.as_ref()?.samples();
        let at = |ms: i64| ((ms.max(0) as u64 * RATE as u64 / 1000) as usize).min(samples.len());
        let cut = samples[at(start_ms)..at(end_ms)].to_vec();
        (!cut.is_empty()).then_some((track, Segment { start_ms, end_ms, samples: cut }))
    }).collect()
}

pub fn backfill(dir: &Path, vad: Option<&Path>, gate: f32, pause_secs: f32, transcribe: &Transcribe, on_line: &OnLine, on_progress: &dyn Fn(f32)) -> Result<(), String> {
    let mut all: Vec<(&'static str, Segment)> = vec![];
    for name in ["me", "them"] {
        let path = dir.join(format!("{name}.wav"));
        let Some(wave) = sherpa_onnx::Wave::read(&path.to_string_lossy()) else { continue };
        let mut seg = Splitter::new(vad, gate, pause_secs);
        let mut segs = seg.push(wave.samples());
        segs.extend(seg.flush());
        all.extend(segs.into_iter().map(|s| (name, s)));
    }
    all.sort_by_key(|(_, s)| s.start_ms);
    let n = all.len().max(1);
    for (i, (track, seg)) in all.iter().enumerate() {
        handle_segment(track, seg, gate, transcribe, on_line);
        on_progress((i + 1) as f32 / n as f32);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skipped_segments_are_read_back_from_the_wav() {
        let q = SegmentQueue::new();
        let seg = |ms: i64| Segment { start_ms: ms, end_ms: ms + 500, samples: vec![0.1; 8000] };
        for i in 0..=QUEUE_CAP as i64 {
            q.push("me", seg(i * 1000));
        }
        assert_eq!(q.take_skipped(), vec![("me", 0, 500)], "the oldest was dropped, and remembered");
        let dir = std::env::temp_dir().join(format!("bingsu-skipped-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut w = hound::WavWriter::create(dir.join("me.wav"), wav_spec()).unwrap();
        for _ in 0..RATE * 2 {
            w.write_sample(1000i16).unwrap();
        }
        w.finalize().unwrap();
        let back = skipped_segments(&dir, vec![("me", 1000, 1500), ("me", 0, 500), ("them", 0, 500)]);
        assert_eq!(back.iter().map(|(t, s)| (*t, s.start_ms, s.samples.len())).collect::<Vec<_>>(), vec![("me", 0, 8000), ("me", 1000, 8000)]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn silence_fills_only_real_gaps() {
        let ms = Duration::from_millis;
        assert_eq!(silence_due(ms(10_000), 0, 1600, ms(50)), 0, "a steady stream is never padded, even when behind");
        assert_eq!(silence_due(ms(10_000), 0, 1600, ms(5_000)), 160_000 - 1600, "after a stall, up to the meeting clock");
        assert_eq!(silence_due(ms(1_000), 20_000, 1600, ms(900)), 0, "never past the clock");
    }

    #[test]
    fn a_stopped_track_says_what_still_works() {
        assert!(trouble(&Source::System, &Err(HEADSET.into())).contains("headphones with a microphone"));
        assert!(trouble(&Source::System, &Ok(())).contains("your side is still being recorded"));
        assert!(trouble(&Source::Mic(None), &Ok(())).contains("trying it again"));
        assert!(trouble(&Source::Mic(None), &Err("No microphone found.".into())).contains("No microphone found."));
    }

    fn tone(secs: f32, amp: f32) -> Vec<f32> {
        (0..(secs * RATE as f32) as usize).map(|i| amp * (i as f32 * 0.07).sin()).collect()
    }

    #[test]
    fn segmenter_finds_two_phrases() {
        let mut s = Segmenter::new(0.01, 0.6);
        let mut x = vec![0.0; RATE as usize]; // 1 s quiet
        x.extend(tone(1.5, 0.2)); // phrase at 1.0–2.5 s
        x.extend(vec![0.0; RATE as usize]); // 1 s pause
        x.extend(tone(1.0, 0.2)); // phrase at 3.5–4.5 s
        x.extend(vec![0.0; RATE as usize]);
        let mut segs = vec![];
        for chunk in x.chunks(1600) {
            segs.extend(s.push(chunk));
        }
        segs.extend(s.flush());
        assert_eq!(segs.len(), 2, "{:?}", segs.iter().map(|s| (s.start_ms, s.end_ms)).collect::<Vec<_>>());
        assert!((segs[0].start_ms - 700).abs() <= 120, "first starts near 1.0 s with preroll: {}", segs[0].start_ms);
        assert!((segs[1].start_ms - 3200).abs() <= 120, "second: {}", segs[1].start_ms);
        assert!(segs[0].end_ms < segs[1].start_ms);
    }

    #[test]
    fn long_speech_is_cut_at_15_seconds() {
        let mut s = Segmenter::new(0.01, 0.8);
        let segs = s.push(&tone(20.0, 0.2));
        assert_eq!(segs.len(), 1);
        assert!(segs[0].samples.len() as f32 / RATE as f32 <= MAX_SEGMENT_SECS + 0.05);
    }

    #[test]
    fn echo_is_hidden_but_short_replies_are_not() {
        let them = vec![(1000, 4000, "we should move the launch to next friday because of the review".to_string())];
        assert!(is_echo("we should move the launch to next friday because", 1200, 4200, &them));
        assert!(!is_echo("yeah okay", 1200, 2000, &them));
        assert!(!is_echo("i think the budget needs a second look before we decide anything", 1200, 4200, &them));
        assert!(!is_echo("we should move the launch to next friday because", 9000, 12000, &them), "too far apart");
    }

    #[test]
    fn queue_drops_the_oldest_when_full() {
        let q = SegmentQueue::new();
        let seg = |ms| Segment { start_ms: ms, end_ms: ms + 1, samples: vec![] };
        let mut dropped = false;
        for i in 0..(QUEUE_CAP as i64 + 2) {
            dropped |= q.push("me", seg(i));
        }
        assert!(dropped);
        assert_eq!(q.pop().unwrap().1.start_ms, 2, "the two oldest went");
        q.close();
    }

    /// P6.9: a whole meeting from two fake tracks, transcribed live. Needs the dev models.
    #[test]
    fn fake_meeting_transcribes_both_tracks() {
        let models = crate::models_dir_for_tests();
        let fixtures = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
        if !models.join("moonshine-base-en").exists() || !fixtures.join("me.wav").exists() {
            eprintln!("skipped: needs the dev models and tests/fixtures");
            return;
        }
        let stt = Arc::new(crate::stt::Stt::load(&models.join("moonshine-base-en"), crate::stt::Family::Moonshine, "Moonshine base", None).unwrap());
        let lines = Arc::new(Mutex::new(vec![]));
        let dir = std::env::temp_dir().join(format!("bingsu-meeting-{}", std::process::id()));
        let (s2, l2) = (stt.clone(), lines.clone());
        let rec = Recorder::start(
            Settings { dir: dir.clone(), vad: Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/silero_vad.onnx")).filter(|p| p.exists()), gate: 0.01, pause_secs: 0.6, live: true, level: None },
            vec![
                Track { name: "me", source: Source::File(fixtures.join("me.wav"), 8.0) },
                Track { name: "them", source: Source::File(fixtures.join("them.wav"), 8.0) },
            ],
            Arc::new(move |x: &[f32]| s2.transcribe(x, RATE)),
            Arc::new(move |track: &str, start, _end, text| l2.lock().unwrap().push((track.to_string(), start, text))),
            Arc::new(|| {}),
        )
        .unwrap();
        thread::sleep(Duration::from_millis(1800));
        rec.finish(&|_| {}).unwrap();
        let lines = lines.lock().unwrap();
        let said = |track: &str| lines.iter().filter(|l| l.0 == track).map(|l| l.2.to_lowercase()).collect::<Vec<_>>().join(" ");
        assert!(said("me").contains("budget"), "me: {:?}", *lines);
        assert!(said("them").contains("friday"), "them: {:?}", *lines);
        // The WAVs are complete and valid.
        let me = sherpa_onnx::Wave::read(&dir.join("me.wav").to_string_lossy()).expect("me.wav");
        assert_eq!(me.sample_rate(), RATE as i32);
        let _ = std::fs::remove_dir_all(dir);
    }
}

