//! Mic in and speakers out. Audio streams aren't Send, so each recording and each playback
//! gets its own thread that opens the device, does the work and drops it (PRD 10.6, rule 3).
use rodio::microphone::MicrophoneBuilder;
use rodio::{DeviceSinkBuilder, Player, Source, buffer::SamplesBuffer};
use std::num::NonZero;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

/// 100 ms windows louder than this count as voiced (about −40 dBFS) until the voice check tunes it.
pub const VOICE_RMS: f32 = 0.01;
/// Below this much voiced audio, a recording is "Didn't catch anything" (FR-15).
pub const MIN_VOICED_MS: u32 = 300;

pub const NO_MIC: &str = "No microphone found. Connect one and try again.";
pub const NO_SPEAKER: &str = "No speaker or headphones found.";

pub struct Recording {
    stop: Arc<AtomicBool>,
    worker: JoinHandle<Result<(Vec<f32>, u32), String>>,
}

/// Opens the mic (the named one if it's connected, else the default) on its own thread and records
/// until `finish()` or `max_secs`. `on_level` gets the loudness (0–1 over −60…0 dB) of every 100 ms.
pub fn start(max_secs: usize, device: Option<String>, on_level: impl Fn(f32) + Send + 'static) -> Result<Recording, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let (opened_tx, opened_rx) = mpsc::channel::<Result<String, String>>();
    let worker = thread::spawn(move || {
        let builder = MicrophoneBuilder::new();
        let chosen = device.and_then(|name| rodio::microphone::available_inputs().ok()?.into_iter().find(|i| i.to_string() == name));
        let mic = match chosen {
            Some(input) => builder.device(input),
            None => builder.default_device(),
        };
        let mic = mic
            .map_err(|_| NO_MIC.to_string())
            .and_then(|b| b.default_config().map_err(|e| e.to_string()))
            .and_then(|b| b.open_stream().map_err(|e| e.to_string()));
        let mic = match mic {
            Ok(mic) => mic,
            Err(e) => {
                let _ = opened_tx.send(Err(e.clone()));
                return Err(e);
            }
        };
        let channels = mic.channels().get() as usize;
        let rate = mic.sample_rate().get();
        let _ = opened_tx.send(Ok(format!("{channels} ch at {rate} Hz")));

        let max = max_secs * rate as usize * channels;
        let window = (rate as usize / 10) * channels;
        let mut buf = Vec::with_capacity(max);
        for sample in mic {
            if flag.load(Ordering::Relaxed) || buf.len() >= max {
                break;
            }
            buf.push(sample);
            if buf.len() % window == 0 {
                on_level(level(rms(&buf[buf.len() - window..])));
            }
        }
        on_level(0.0);
        Ok((to_mono(&buf, channels), rate))
    });
    // Wait for the device to open so "no microphone" is reported at once. If macOS is still
    // showing its permission prompt, carry on; finish() reports any later failure.
    match opened_rx.recv_timeout(Duration::from_secs(3)) {
        Ok(Err(e)) => {
            let _ = worker.join();
            Err(e)
        }
        Ok(Ok(desc)) => {
            log::info!("mic open: {desc}");
            Ok(Recording { stop, worker })
        }
        Err(_) => Ok(Recording { stop, worker }),
    }
}

impl Recording {
    pub fn finish(self) -> Result<(Vec<f32>, u32), String> {
        self.stop.store(true, Ordering::Relaxed);
        self.worker.join().map_err(|_| "The recording thread crashed.".to_string())?
    }
}

pub struct Playback {
    stop: Arc<AtomicBool>,
    worker: JoinHandle<()>,
}

impl Playback {
    /// Cuts the clip off at once and waits for the device to close.
    pub fn stop(self) {
        self.stop.store(true, Ordering::Relaxed);
        let _ = self.worker.join();
    }
}

/// Streams mono chunks to the default output as they arrive (P5.1). Send chunks on the returned
/// sender; drop it when there are no more. `on_progress(played_secs, ended)` runs about 4 times a second.
pub fn play_stream(
    rate: u32,
    on_progress: impl Fn(f32, bool) + Send + 'static,
) -> Result<(Playback, mpsc::Sender<Vec<f32>>), String> {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = stop.clone();
    let (chunks_tx, chunks_rx) = mpsc::channel::<Vec<f32>>();
    let (opened_tx, opened_rx) = mpsc::channel::<Result<(), String>>();
    let worker = thread::spawn(move || {
        let mut sink = match DeviceSinkBuilder::open_default_sink() {
            Ok(sink) => sink,
            Err(e) => {
                log::warn!("no output device: {e}");
                let _ = opened_tx.send(Err(NO_SPEAKER.to_string()));
                return;
            }
        };
        sink.log_on_drop(false);
        let player = Player::connect_new(sink.mixer());
        let rate = NonZero::new(rate).unwrap_or(NonZero::new(24_000).unwrap());
        let _ = opened_tx.send(Ok(()));
        let mut more = true;
        let mut queued_secs = 0.0f32;
        let mut started: Option<std::time::Instant> = None;
        let mut last_report = std::time::Instant::now();
        loop {
            if flag.load(Ordering::Relaxed) {
                break;
            }
            loop {
                match chunks_rx.try_recv() {
                    Ok(chunk) => {
                        queued_secs += chunk.len() as f32 / rate.get() as f32;
                        player.append(SamplesBuffer::new(NonZero::new(1).unwrap(), rate, chunk));
                        started.get_or_insert_with(std::time::Instant::now);
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        more = false;
                        break;
                    }
                }
            }
            if !more && player.empty() {
                break;
            }
            if last_report.elapsed() >= Duration::from_millis(250) {
                last_report = std::time::Instant::now();
                let played = started.map_or(0.0, |t| t.elapsed().as_secs_f32().min(queued_secs));
                on_progress(played, false);
            }
            thread::sleep(Duration::from_millis(30));
        }
        player.stop();
        on_progress(queued_secs, true);
    });
    match opened_rx.recv() {
        Ok(Ok(())) => Ok((Playback { stop, worker }, chunks_tx)),
        Ok(Err(e)) => {
            let _ = worker.join();
            Err(e)
        }
        Err(_) => Err(NO_SPEAKER.to_string()),
    }
}

impl Playback {
    /// A flag the synthesis thread checks between sentences, so Stop also stops generating.
    pub fn stop_flag(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }
}

/// Every connected input device, by name (P3.5).
pub fn input_names() -> Vec<String> {
    rodio::microphone::available_inputs().map(|v| v.iter().map(|i| i.to_string()).collect()).unwrap_or_default()
}

/// The default input device's name, for the footer.
pub fn input_name() -> Option<String> {
    use rodio::cpal::traits::HostTrait;
    let device = rodio::cpal::default_host().default_input_device()?;
    rodio::DeviceTrait::description(&device).ok().map(|d| d.name().to_string())
}

/// The default output device's name, for the footer.
pub fn output_name() -> Option<String> {
    use rodio::cpal::traits::HostTrait;
    let device = rodio::cpal::default_host().default_output_device()?;
    rodio::DeviceTrait::description(&device).ok().map(|d| d.name().to_string())
}

pub fn to_mono(interleaved: &[f32], channels: usize) -> Vec<f32> {
    if channels <= 1 {
        return interleaved.to_vec();
    }
    interleaved
        .chunks(channels)
        .map(|frame| frame.iter().sum::<f32>() / channels as f32)
        .collect()
}

pub fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    (samples.iter().map(|s| s * s).sum::<f32>() / samples.len() as f32).sqrt()
}

/// Loudness for the level meter: 0 at −60 dB, 1 at 0 dB.
pub fn level(rms: f32) -> f32 {
    ((20.0 * rms.max(1e-6).log10() + 60.0) / 60.0).clamp(0.0, 1.0)
}

/// Milliseconds of clearly voiced audio: 100 ms windows whose RMS is above `gate` (FR-15).
/// A peak check isn't enough, because one desk knock passes it.
pub fn voiced_ms(samples: &[f32], rate: u32, gate: f32) -> u32 {
    let window = (rate as usize / 10).max(1);
    samples.chunks(window).filter(|w| w.len() == window && rms(w) > gate).count() as u32 * 100
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tone(secs: f32, amp: f32, rate: u32) -> Vec<f32> {
        (0..(secs * rate as f32) as usize)
            .map(|i| amp * (i as f32 * 220.0 * std::f32::consts::TAU / rate as f32).sin())
            .collect()
    }

    #[test]
    fn mono_averages_channels() {
        assert_eq!(to_mono(&[1.0, 0.0, 0.5, 0.5], 2), vec![0.5, 0.5]);
        assert_eq!(to_mono(&[0.2, 0.4], 1), vec![0.2, 0.4]);
    }

    #[test]
    fn silence_is_not_voiced() {
        assert_eq!(voiced_ms(&vec![0.0; 48_000], 48_000, VOICE_RMS), 0);
        assert_eq!(voiced_ms(&vec![0.001; 48_000], 48_000, VOICE_RMS), 0); // a quiet room
    }

    #[test]
    fn a_knock_is_not_speech() {
        let mut s = vec![0.0; 48_000 * 3];
        for x in &mut s[1000..1300] {
            *x = 0.9; // a 6 ms spike
        }
        assert!(voiced_ms(&s, 48_000, VOICE_RMS) < MIN_VOICED_MS);
    }

    #[test]
    fn a_second_of_voice_is_voiced() {
        let ms = voiced_ms(&tone(1.0, 0.1, 16_000), 16_000, VOICE_RMS);
        assert_eq!(ms, 1000);
    }

    #[test]
    fn level_maps_decibels() {
        assert_eq!(level(0.0), 0.0);
        assert!((level(1.0) - 1.0).abs() < 1e-6);
        assert!((level(0.001) - 0.0).abs() < 1e-6); // −60 dB
        assert!((level(0.0316) - 0.5).abs() < 0.01); // −30 dB
    }
}
