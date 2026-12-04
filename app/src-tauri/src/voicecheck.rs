//! The voice check (P2.5) and the personal accuracy test's word error rate (P2.6).
//! Pure functions, tested on synthetic audio.
use serde::{Deserialize, Serialize};

/// The three sentences the voice check shows, in order.
pub const SENTENCES: [&str; 3] = [
    "The quick brown fox jumps over the lazy dog.",
    "Please remind me to call the dentist on Thursday afternoon.",
    "Strawberry shaved ice tastes best on a hot summer day.",
];
/// How long the check waits in silence before the first sentence.
pub const QUIET_SECS: f32 = 2.0;
const FRAME_SECS: f32 = 0.03;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Profile {
    /// 10th-percentile RMS of the quiet part, in dBFS.
    pub noise_db: f32,
    /// RMS of the voiced frames, in dBFS.
    pub loudness_db: f32,
    /// 10th to 90th percentile of the fundamental frequency, in Hz.
    pub pitch_low: f32,
    pub pitch_high: f32,
    /// Words per second of speech.
    pub pace: f32,
    /// The faint-recording gate (FR-15), tuned to sit between your room and your voice.
    pub gate_rms: f32,
    /// How long to wait at a pause before ending a phrase (P4.5 uses it).
    pub pause_secs: f32,
}

fn rms(x: &[f32]) -> f32 {
    if x.is_empty() {
        return 0.0;
    }
    (x.iter().map(|s| s * s).sum::<f32>() / x.len() as f32).sqrt()
}

fn db(rms: f32) -> f32 {
    20.0 * rms.max(1e-6).log10()
}

fn percentile(values: &mut [f32], p: f32) -> f32 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let i = ((values.len() - 1) as f32 * p).round() as usize;
    values[i]
}

/// The YIN pitch estimate for one frame, in Hz, or None if it isn't clearly periodic.
pub fn yin(frame: &[f32], rate: u32) -> Option<f32> {
    let min_lag = (rate as f32 / 400.0) as usize; // 400 Hz
    let max_lag = ((rate as f32 / 60.0) as usize).min(frame.len() / 2); // 60 Hz
    if max_lag <= min_lag + 2 {
        return None;
    }
    let w = frame.len() - max_lag;
    let diff: Vec<f32> = (0..=max_lag)
        .map(|tau| (0..w).map(|j| (frame[j] - frame[j + tau]).powi(2)).sum())
        .collect();
    // Cumulative mean normalized difference.
    let mut cmnd = vec![1.0f32; max_lag + 1];
    let mut running = 0.0;
    for tau in 1..=max_lag {
        running += diff[tau];
        cmnd[tau] = if running > 0.0 { diff[tau] * tau as f32 / running } else { 1.0 };
    }
    let threshold = 0.15;
    let mut tau = min_lag;
    while tau < max_lag {
        if cmnd[tau] < threshold {
            while tau + 1 < max_lag && cmnd[tau + 1] < cmnd[tau] {
                tau += 1;
            }
            // Parabolic interpolation around the dip.
            let (a, b, c) = (cmnd[tau - 1], cmnd[tau], cmnd[tau + 1]);
            let shift = (a - c) / (2.0 * (a - 2.0 * b + c)).max(1e-9);
            return Some(rate as f32 / (tau as f32 + shift.clamp(-1.0, 1.0)));
        }
        tau += 1;
    }
    None
}

/// Measures a voice-check recording: `QUIET_SECS` of silence, then the three sentences.
pub fn analyze(samples: &[f32], rate: u32) -> Profile {
    let frame = ((rate as f32 * FRAME_SECS) as usize).max(1);
    let quiet_end = ((QUIET_SECS * rate as f32) as usize).min(samples.len());
    let frames = |x: &[f32]| x.chunks(frame).filter(|f| f.len() == frame).map(rms).collect::<Vec<f32>>();

    // Skip the first 0.3 s: the mic often clicks on.
    let skip = ((0.3 * rate as f32) as usize).min(quiet_end);
    let mut quiet = frames(&samples[skip..quiet_end]);
    let noise = percentile(&mut quiet, 0.1).max(1e-5);

    let speech = &samples[quiet_end..];
    let speech_frames: Vec<&[f32]> = speech.chunks(frame).filter(|f| f.len() == frame).collect();
    let voiced_floor = (noise * 4.0).max(0.004);
    let voiced: Vec<&&[f32]> = speech_frames.iter().filter(|f| rms(f) > voiced_floor).collect();
    let voice_rms = rms(&voiced.iter().flat_map(|f| f.iter().copied()).collect::<Vec<f32>>());

    let mut pitches: Vec<f32> = voiced.iter().filter_map(|f| yin(f, rate)).collect();
    let pitch_low = percentile(&mut pitches.clone(), 0.1);
    let pitch_high = percentile(&mut pitches, 0.9);

    // Pace: words over the time from the first to the last voiced frame.
    let first = speech_frames.iter().position(|f| rms(f) > voiced_floor);
    let last = speech_frames.iter().rposition(|f| rms(f) > voiced_floor);
    let words: usize = SENTENCES.iter().map(|s| s.split_whitespace().count()).sum();
    let span = match (first, last) {
        (Some(a), Some(b)) if b > a => (b - a + 1) as f32 * FRAME_SECS,
        _ => 0.0,
    };
    let pace = if span > 0.0 { words as f32 / span } else { 0.0 };

    // The gate sits halfway (in dB) between the room and the voice, within sane bounds.
    let gate_rms = if voice_rms > 0.0 { (noise * voice_rms).sqrt().clamp(0.003, 0.03) } else { 0.01 };
    // Slower talkers pause longer mid-sentence: 0.8 s at 3 words/s, up to 1.4 s.
    let pause_secs = if pace > 0.0 { (2.4 / pace).clamp(0.6, 1.4) } else { 1.0 };

    Profile {
        noise_db: db(noise),
        loudness_db: db(voice_rms),
        pitch_low,
        pitch_high,
        pace,
        gate_rms,
        pause_secs,
    }
}

/// Plain-words feedback for the profile, or None when everything looks fine.
pub fn advice(p: &Profile) -> Option<&'static str> {
    if p.loudness_db < -38.0 {
        Some("You speak softly. Move closer, or raise the input volume.")
    } else if p.noise_db > -45.0 {
        Some("Your room is a little noisy. A quieter spot or a headset will help.")
    } else {
        None
    }
}

/// Word-level edit distance between a reference and what a model heard.
pub fn word_errors(reference: &str, heard: &str) -> (usize, usize) {
    let r = crate::stt::words(reference);
    let h = crate::stt::words(heard);
    let mut prev: Vec<usize> = (0..=h.len()).collect();
    for (i, rw) in r.iter().enumerate() {
        let mut cur = vec![i + 1; h.len() + 1];
        for (j, hw) in h.iter().enumerate() {
            let sub = prev[j] + usize::from(rw != hw);
            cur[j + 1] = sub.min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    (prev[h.len()], r.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(hz: f32, secs: f32, amp: f32, rate: u32) -> Vec<f32> {
        (0..(secs * rate as f32) as usize)
            .map(|i| {
                let t = i as f32 / rate as f32;
                // A voice-like tone: fundamental plus two harmonics.
                amp * ((hz * t * std::f32::consts::TAU).sin()
                    + 0.5 * (2.0 * hz * t * std::f32::consts::TAU).sin()
                    + 0.25 * (3.0 * hz * t * std::f32::consts::TAU).sin())
                    / 1.75
            })
            .collect()
    }

    #[test]
    fn yin_finds_the_fundamental() {
        let rate = 16_000;
        for hz in [90.0, 140.0, 220.0] {
            let f = tone(hz, 0.03, 0.3, rate);
            let found = yin(&f, rate).expect("pitch");
            assert!((found - hz).abs() < hz * 0.03, "{hz} Hz -> {found}");
        }
        assert!(yin(&vec![0.0; 480], rate).is_none());
    }

    #[test]
    fn analyze_measures_a_synthetic_check() {
        let rate = 16_000;
        let mut x: Vec<f32> = (0..(2.0 * rate as f32) as usize).map(|i| 0.002 * ((i * 7919 % 101) as f32 / 50.0 - 1.0)).collect();
        x.extend(tone(150.0, 9.0, 0.2, rate));
        let p = analyze(&x, rate);
        assert!(p.noise_db < -50.0, "noise {}", p.noise_db);
        assert!(p.loudness_db > -25.0, "loudness {}", p.loudness_db);
        assert!((p.pitch_low - 150.0).abs() < 8.0 && (p.pitch_high - 150.0).abs() < 8.0, "{p:?}");
        assert!(p.gate_rms > 0.003 && p.gate_rms < 0.03);
        assert!((p.pace - 29.0 / 9.0).abs() < 0.3, "pace {}", p.pace);
    }

    #[test]
    fn word_errors_count_edits() {
        assert_eq!(word_errors("The cat sat.", "the cat sat"), (0, 3));
        assert_eq!(word_errors("the cat sat", "the bat sat down"), (2, 3));
        assert_eq!(word_errors("one two three", ""), (3, 3));
    }

    #[test]
    fn soft_voices_get_advice() {
        let p = Profile { loudness_db: -45.0, noise_db: -60.0, ..Default::default() };
        assert!(advice(&p).unwrap().contains("softly"));
        assert!(advice(&Profile { loudness_db: -20.0, noise_db: -60.0, ..Default::default() }).is_none());
    }
}
