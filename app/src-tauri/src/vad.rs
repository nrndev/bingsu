//! Silero voice activity detection through sherpa-onnx (P4.5). It finds where speech starts and
//! ends, so silence never reaches the speech model, long dictation is split into phrases, and a
//! meeting's transcript gets one line per phrase. `silero_vad.onnx` (MIT, 644 KB) ships in the app.
use crate::meeting::{RATE, Segment};
use sherpa_onnx::{VadModelConfig, VoiceActivityDetector};
use std::path::Path;

const WINDOW: usize = 512; // Silero's window at 16 kHz
/// Phrases longer than this are cut, so one long monologue doesn't stall the transcript.
const MAX_SPEECH_SECS: f32 = 15.0;

pub struct Vad {
    inner: VoiceActivityDetector,
    pending: Vec<f32>,
}

impl Vad {
    /// `pause_secs` is how long a pause ends a phrase; the voice check tunes it to your pace.
    /// Yogurt found 0.6 s cut speech into fragments that decoded worse, so it never goes below 0.6.
    pub fn new(model: &Path, pause_secs: f32) -> Option<Self> {
        let mut config = VadModelConfig::default();
        config.silero_vad.model = Some(model.to_string_lossy().into_owned());
        config.silero_vad.threshold = 0.5;
        config.silero_vad.min_silence_duration = pause_secs.clamp(0.6, 1.5);
        config.silero_vad.min_speech_duration = 0.25;
        config.silero_vad.window_size = WINDOW as i32;
        config.silero_vad.max_speech_duration = MAX_SPEECH_SECS;
        config.sample_rate = RATE as i32;
        config.num_threads = 1;
        let inner = VoiceActivityDetector::create(&config, 60.0)?;
        Some(Self { inner, pending: vec![] })
    }

    fn drain(&self) -> Vec<Segment> {
        let mut out = vec![];
        while !self.inner.is_empty() {
            if let Some(s) = self.inner.front() {
                let start = s.start().max(0) as i64;
                let samples = s.samples().to_vec();
                let end = start + samples.len() as i64;
                out.push(Segment { start_ms: start * 1000 / RATE as i64, end_ms: end * 1000 / RATE as i64, samples });
            }
            self.inner.pop();
        }
        out
    }

    /// Feeds 16 kHz mono samples; returns the phrases that have ended.
    pub fn push(&mut self, samples: &[f32]) -> Vec<Segment> {
        self.pending.extend_from_slice(samples);
        // One window per call, as sherpa-onnx's examples do; collect phrases as they end.
        let mut out = vec![];
        let mut used = 0;
        while self.pending.len() - used >= WINDOW {
            self.inner.accept_waveform(&self.pending[used..used + WINDOW]);
            used += WINDOW;
            out.extend(self.drain());
        }
        self.pending.drain(..used);
        out
    }

    /// Ends the stream and returns the last phrase, if any.
    pub fn flush(&mut self) -> Vec<Segment> {
        if !self.pending.is_empty() {
            let mut rest = std::mem::take(&mut self.pending);
            rest.resize(WINDOW, 0.0);
            self.inner.accept_waveform(&rest);
        }
        self.inner.flush();
        self.drain()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// Resamples any-rate mono audio to 16 kHz.
    fn to_16k(samples: &[f32], rate: u32) -> Vec<f32> {
        if rate == RATE {
            return samples.to_vec();
        }
        sherpa_onnx::LinearResampler::create(rate as i32, RATE as i32).map(|r| r.resample(samples, true)).unwrap_or_default()
    }

    /// The phrases in a whole recording, for these tests (16 kHz), or None when the VAD model isn't available.
    fn phrases(model: Option<&Path>, samples: &[f32], rate: u32, pause_secs: f32) -> Option<Vec<Segment>> {
        let mut vad = Vad::new(model?, pause_secs)?;
        let audio = to_16k(samples, rate);
        let mut out = vad.push(&audio);
        out.extend(vad.flush());
        Some(out)
    }

    fn model() -> Option<PathBuf> {
        let p = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/silero_vad.onnx");
        p.exists().then_some(p)
    }

    #[test]
    fn silence_has_no_phrases() {
        let Some(m) = model() else { return eprintln!("skipped: no silero_vad.onnx") };
        let segs = phrases(Some(&m), &vec![0.0; RATE as usize * 3], RATE, 0.8).unwrap();
        assert!(segs.is_empty(), "{} segments in silence", segs.len());
    }

    #[test]
    fn speech_with_a_gap_is_two_phrases_on_the_meeting_clock() {
        let Some(m) = model() else { return eprintln!("skipped: no silero_vad.onnx") };
        let fixture = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/me.wav");
        let wave = sherpa_onnx::Wave::read(&fixture.to_string_lossy()).expect("fixture");
        let speech = to_16k(wave.samples(), wave.sample_rate() as u32);
        let mut audio = vec![0.0; RATE as usize]; // 1 s quiet
        audio.extend(&speech);
        audio.extend(vec![0.0; RATE as usize * 2]); // a 2 s pause
        let second_at = audio.len();
        audio.extend(&speech);
        audio.extend(vec![0.0; RATE as usize]);
        let segs = phrases(Some(&m), &audio, RATE, 0.8).unwrap();
        assert!(segs.len() >= 2, "{:?}", segs.iter().map(|s| (s.start_ms, s.end_ms)).collect::<Vec<_>>());
        assert!((segs[0].start_ms - 1000).abs() < 400, "first phrase near 1 s: {}", segs[0].start_ms);
        let second_ms = (second_at * 1000 / RATE as usize) as i64;
        assert!(segs.iter().any(|s| (s.start_ms - second_ms).abs() < 400), "a phrase starts near {second_ms} ms");
    }
}
