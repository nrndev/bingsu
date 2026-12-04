//! Text to speech (sherpa-onnx OfflineTts) for every voice family in the catalog (P2.3).
//! Pocket TTS voices are reference clips; Kokoro, Kitten and Piper voices are speaker ids.
use crate::catalog::VoiceMeta;
use sherpa_onnx::{GenerationConfig, OfflineTts, OfflineTtsConfig, Wave};
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Pocket,
    Kokoro,
    Kitten,
    Piper,
}

impl Family {
    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "pocket" => Self::Pocket,
            "kokoro" => Self::Kokoro,
            "kitten" => Self::Kitten,
            "piper" => Self::Piper,
            _ => return None,
        })
    }

    /// Only these read GenerationConfig.speed; sherpa-onnx's Pocket TTS ignores it (P2.3).
    pub fn has_speed(self) -> bool {
        !matches!(self, Self::Pocket)
    }
}

enum Kind {
    Clip { samples: Vec<f32>, sample_rate: i32 },
    Speaker(i32),
}

pub struct Voice {
    pub name: String,
    kind: Kind,
}

pub struct Tts {
    engine: OfflineTts,
    pub voices: Vec<Voice>,
    pub family: Family,
    pub name: String,
}

fn file_in(dir: &Path, matches: impl Fn(&str) -> bool) -> Option<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| matches(n))
        .collect();
    names.sort_by_key(|n| (!n.contains("int8"), n.len()));
    names.first().map(|n| dir.join(n).to_string_lossy().into_owned())
}

fn need(dir: &Path, what: &str, matches: impl Fn(&str) -> bool) -> Result<Option<String>, String> {
    file_in(dir, matches).map(Some).ok_or_else(|| format!("Couldn't find the {what} in {}.", dir.display()))
}

impl Tts {
    /// `voices` comes from the catalog for speaker-id families; Pocket TTS reads voices/*.wav.
    pub fn load(dir: &Path, family: Family, name: &str, voices: &[VoiceMeta]) -> Result<Self, String> {
        if !dir.is_dir() {
            return Err(format!("Couldn't load {name} from {}: the folder is missing.", dir.display()));
        }
        let path = |n: &str| Some(dir.join(n).to_string_lossy().into_owned());
        let espeak = dir.join("espeak-ng-data").is_dir().then(|| path("espeak-ng-data")).flatten();
        let mut config = OfflineTtsConfig::default();
        let model = &mut config.model;
        match family {
            Family::Pocket => {
                let p = &mut model.pocket;
                p.lm_flow = need(dir, "flow model", |n| n.starts_with("lm_flow"))?;
                p.lm_main = need(dir, "main model", |n| n.starts_with("lm_main"))?;
                p.encoder = need(dir, "voice encoder", |n| n.starts_with("encoder"))?;
                p.decoder = need(dir, "decoder", |n| n.starts_with("decoder"))?;
                p.text_conditioner = need(dir, "text conditioner", |n| n.starts_with("text_conditioner"))?;
                p.vocab_json = need(dir, "vocabulary", |n| n == "vocab.json")?;
                p.token_scores_json = need(dir, "token scores", |n| n == "token_scores.json")?;
            }
            Family::Kokoro => {
                let k = &mut model.kokoro;
                k.model = need(dir, "model", |n| n.starts_with("model") && n.ends_with(".onnx"))?;
                k.voices = need(dir, "voices", |n| n == "voices.bin")?;
                k.tokens = need(dir, "tokens", |n| n == "tokens.txt")?;
                k.data_dir = espeak.clone();
                let lexicons: Vec<String> = ["lexicon-us-en.txt", "lexicon-zh.txt"]
                    .iter()
                    .filter(|f| dir.join(f).exists())
                    .map(|f| dir.join(f).to_string_lossy().into_owned())
                    .collect();
                if !lexicons.is_empty() {
                    k.lexicon = Some(lexicons.join(","));
                }
                if dir.join("dict").is_dir() {
                    k.dict_dir = path("dict");
                }
            }
            Family::Kitten => {
                let k = &mut model.kitten;
                k.model = need(dir, "model", |n| n.starts_with("model") && n.ends_with(".onnx"))?;
                k.voices = need(dir, "voices", |n| n == "voices.bin")?;
                k.tokens = need(dir, "tokens", |n| n == "tokens.txt")?;
                k.data_dir = espeak.clone();
            }
            Family::Piper => {
                let v = &mut model.vits;
                v.model = need(dir, "model", |n| n.ends_with(".onnx"))?;
                v.tokens = need(dir, "tokens", |n| n == "tokens.txt")?;
                v.data_dir = espeak.clone();
            }
        }
        model.num_threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(4) as i32);
        let engine = OfflineTts::create(&config).ok_or_else(|| format!("Couldn't load {name} from {}.", dir.display()))?;

        let mut list = match family {
            Family::Pocket => clip_voices(dir)?,
            _ => voices
                .iter()
                .map(|v| Voice { name: v.name.to_lowercase(), kind: Kind::Speaker(v.sid.unwrap_or(0)) })
                .collect(),
        };
        if list.is_empty() {
            return Err(format!("No voices found for {name}."));
        }
        if family == Family::Pocket {
            // bria first, as the default; the rest alphabetically.
            list.sort_by(|a, b| (a.name != "bria", &a.name).cmp(&(b.name != "bria", &b.name)));
        }
        Ok(Self { engine, voices: list, family, name: name.to_string() })
    }

    pub fn voice_names(&self) -> Vec<String> {
        self.voices.iter().map(|v| v.name.clone()).collect()
    }

    /// Returns mono samples and their sample rate.
    pub fn synthesize(&self, text: &str, voice_name: &str, speed: f32) -> Result<(Vec<f32>, u32), String> {
        let voice = self
            .voices
            .iter()
            .find(|v| v.name == voice_name.to_lowercase())
            .or_else(|| self.voices.first())
            .ok_or("No voice available.")?;
        let mut config = GenerationConfig::default();
        if self.family.has_speed() {
            config.speed = speed.clamp(0.7, 1.4);
        }
        match &voice.kind {
            Kind::Clip { samples, sample_rate } => {
                config.reference_audio = Some(samples.clone());
                config.reference_sample_rate = *sample_rate;
            }
            Kind::Speaker(sid) => config.sid = *sid,
        }
        // Returning true keeps generating; P5.1 returns false to stop early.
        let audio = self
            .engine
            .generate_with_config(text, &config, Some(|_: &[f32], _: f32| true))
            .ok_or("Couldn't read that aloud.")?;
        Ok((audio.samples().to_vec(), audio.sample_rate() as u32))
    }
}

fn clip_voices(dir: &Path) -> Result<Vec<Voice>, String> {
    Ok(std::fs::read_dir(dir.join("voices"))
        .map_err(|e| format!("Couldn't read the voices in {}: {e}", dir.display()))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().is_some_and(|x| x.eq_ignore_ascii_case("wav")))
        .filter_map(|p| {
            let wave = Wave::read(&p.to_string_lossy())?;
            let name = p.file_stem()?.to_string_lossy().to_lowercase();
            Some(Voice { name, kind: Kind::Clip { samples: wave.samples().to_vec(), sample_rate: wave.sample_rate() } })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The Phase 0 loopback, inside the app crate. Needs the dev models.
    #[test]
    fn loopback_round_trip() {
        let models = crate::models_dir_for_tests();
        if !models.join("pocket-tts").exists() {
            eprintln!("skipped: no models at {}", models.display());
            return;
        }
        let tts = Tts::load(&models.join("pocket-tts"), Family::Pocket, "Pocket TTS", &[]).expect("load tts");
        assert_eq!(tts.voice_names().first().map(String::as_str), Some("bria"));
        let stt = crate::stt::Stt::load(&models.join("moonshine-base-en"), crate::stt::Family::Moonshine, "Moonshine base", None)
            .expect("load stt");
        // Pocket TTS samples randomly, so one take in a few can come out slurred: allow three.
        let mut heard = String::new();
        for _ in 0..3 {
            let (samples, rate) = tts.synthesize("Send the invoice on Friday.", "bria", 1.0).expect("speak");
            assert_eq!(rate, 24_000);
            heard = stt.transcribe(&samples, rate).to_lowercase();
            if heard.contains("invoice") && heard.contains("friday") {
                return;
            }
        }
        panic!("three takes in a row were misheard; last: {heard}");
    }

    #[test]
    fn only_pocket_ignores_speed() {
        assert!(!Family::Pocket.has_speed());
        assert!(Family::Kokoro.has_speed() && Family::Kitten.has_speed() && Family::Piper.has_speed());
    }
}
