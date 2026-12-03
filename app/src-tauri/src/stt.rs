//! Speech to text (sherpa-onnx OfflineRecognizer) for every speech family in the catalog (P2.3).
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig};
use std::collections::HashSet;
use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Family {
    Moonshine,
    Whisper,
    Transducer,
    SenseVoice,
    Omnilingual,
}

impl Family {
    pub fn from_name(name: &str) -> Option<Self> {
        Some(match name {
            "moonshine" => Self::Moonshine,
            "whisper" => Self::Whisper,
            "transducer" => Self::Transducer,
            "sense_voice" => Self::SenseVoice,
            "omnilingual" => Self::Omnilingual,
            _ => return None,
        })
    }

    /// Guesses the family from file names, for folders you add yourself (P5.9).
    pub fn detect(dir: &Path) -> Option<Self> {
        let names = file_names(dir);
        let has = |f: &dyn Fn(&str) -> bool| names.iter().any(|n| f(n));
        let dir_name = dir.file_name()?.to_string_lossy().to_lowercase();
        if has(&|n| n.ends_with(".ort")) || has(&|n| n.starts_with("uncached_decode")) {
            Some(Self::Moonshine)
        } else if has(&|n| n.contains("-encoder.") && n.ends_with(".onnx")) {
            Some(Self::Whisper)
        } else if has(&|n| n.starts_with("joiner")) {
            Some(Self::Transducer)
        } else if dir_name.contains("sense-voice") || dir_name.contains("sense_voice") {
            Some(Self::SenseVoice)
        } else if dir_name.contains("omnilingual") {
            Some(Self::Omnilingual)
        } else {
            None
        }
    }
}

fn file_names(dir: &Path) -> Vec<String> {
    std::fs::read_dir(dir)
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.file_name().to_string_lossy().into_owned()).collect())
        .unwrap_or_default()
}

/// The first file whose name matches, preferring int8 builds.
fn pick(dir: &Path, matches: impl Fn(&str) -> bool) -> Option<String> {
    let mut names: Vec<String> = file_names(dir).into_iter().filter(|n| matches(n)).collect();
    names.sort_by_key(|n| (!n.contains("int8"), n.len()));
    names.first().map(|n| dir.join(n).to_string_lossy().into_owned())
}

fn need(dir: &Path, what: &str, matches: impl Fn(&str) -> bool) -> Result<Option<String>, String> {
    pick(dir, matches).map(Some).ok_or_else(|| format!("Couldn't find the {what} in {}.", dir.display()))
}

pub struct Stt {
    recognizer: OfflineRecognizer,
    pub family: Family,
    pub name: String,
}

impl Stt {
    /// `language`: the one language you speak, from `pinned_language`, or None to let the model guess.
    pub fn load(dir: &Path, family: Family, name: &str, language: Option<&str>) -> Result<Self, String> {
        if !dir.is_dir() {
            return Err(format!("Couldn't load {name} from {}: the folder is missing.", dir.display()));
        }
        let mut config = OfflineRecognizerConfig::default();
        let mc = &mut config.model_config;
        let tokens = |d: &Path| need(d, "tokens", |n| n.ends_with("tokens.txt"));
        match family {
            Family::Moonshine => {
                if pick(dir, |n| n == "decoder_model_merged.ort").is_some() {
                    mc.moonshine.encoder = need(dir, "encoder", |n| n == "encoder_model.ort")?;
                    mc.moonshine.merged_decoder = need(dir, "decoder", |n| n == "decoder_model_merged.ort")?;
                } else {
                    mc.moonshine.preprocessor = need(dir, "preprocessor", |n| n.starts_with("preprocess"))?;
                    mc.moonshine.encoder = need(dir, "encoder", |n| n.starts_with("encode"))?;
                    mc.moonshine.uncached_decoder = need(dir, "decoder", |n| n.starts_with("uncached_decode"))?;
                    mc.moonshine.cached_decoder = need(dir, "decoder", |n| n.starts_with("cached_decode"))?;
                }
            }
            Family::Whisper => {
                mc.whisper.encoder = need(dir, "encoder", |n| n.contains("-encoder.") && n.ends_with(".onnx"))?;
                mc.whisper.decoder = need(dir, "decoder", |n| n.contains("-decoder.") && n.ends_with(".onnx"))?;
                mc.whisper.task = Some("transcribe".into());
                // Unset, Whisper guesses the language again for every phrase (Yogurt #69, #107).
                mc.whisper.language = language.map(str::to_string);
                mc.whisper.tail_paddings = -1;
            }
            Family::Transducer => {
                mc.transducer.encoder = need(dir, "encoder", |n| n.starts_with("encoder") && n.ends_with(".onnx"))?;
                mc.transducer.decoder = need(dir, "decoder", |n| n.starts_with("decoder") && n.ends_with(".onnx"))?;
                mc.transducer.joiner = need(dir, "joiner", |n| n.starts_with("joiner") && n.ends_with(".onnx"))?;
                mc.model_type = Some("nemo_transducer".into());
            }
            Family::SenseVoice => {
                mc.sense_voice.model = need(dir, "model", |n| n.starts_with("model") && n.ends_with(".onnx"))?;
                mc.sense_voice.language = Some(language.unwrap_or("auto").into());
                mc.sense_voice.use_itn = true;
            }
            Family::Omnilingual => {
                mc.omnilingual.model = need(dir, "model", |n| n.starts_with("model") && n.ends_with(".onnx"))?;
            }
        }
        mc.tokens = tokens(dir)?;
        // Up to 4 threads; more rarely helps (Yogurt caps at 4 too).
        mc.num_threads = std::thread::available_parallelism().map_or(2, |n| n.get().min(4) as i32);
        let recognizer = OfflineRecognizer::create(&config)
            .ok_or_else(|| format!("Couldn't load {name} from {}.", dir.display()))?;
        Ok(Self { recognizer, family, name: name.to_string() })
    }

    /// Mono f32 samples at any rate; sherpa-onnx resamples to 16 kHz.
    pub fn transcribe(&self, samples: &[f32], sample_rate: u32) -> String {
        let stream = self.recognizer.create_stream();
        stream.accept_waveform(sample_rate as i32, samples);
        self.recognizer.decode(&stream);
        stream.get_result().map(|r| r.text.trim().to_string()).unwrap_or_default()
    }
}

/// The language to fix the model to: only when you speak exactly one, and only for families that can be
/// told (Whisper; SenseVoice for its five). Two or more, and the model listens for any of them.
pub fn pinned_language(family: Family, langs: &[String]) -> Option<String> {
    let [lang] = langs else { return None };
    match family {
        Family::Whisper => Some(lang.clone()),
        Family::SenseVoice if ["zh", "en", "ja", "ko", "yue"].contains(&lang.as_str()) => Some(lang.clone()),
        _ => None,
    }
}

/// FR-17: a transcript of 8 or more words where no more than a quarter are distinct is a model loop.
pub fn looks_like_loop(text: &str) -> bool {
    let words = words(text);
    if words.len() < 8 {
        return false;
    }
    let distinct: HashSet<&String> = words.iter().collect();
    distinct.len() * 4 <= words.len()
}

/// Lowercase words without punctuation.
pub fn words(text: &str) -> Vec<String> {
    text.split_whitespace()
        .map(|w| w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase())
        .filter(|w| !w.is_empty())
        .collect()
}

/// Whisper invents these on near-silence (P2.3). Drop them when the audio was faint.
pub fn whisper_stock_phrase(text: &str, voiced_ms: u32) -> bool {
    const STOCK: [&str; 8] = [
        "thank you",
        "thanks for watching",
        "thank you for watching",
        "please subscribe",
        "subtitles by the amaraorg community",
        "you",
        "bye",
        "thank you very much",
    ];
    voiced_ms < 1500 && STOCK.contains(&words(text).join(" ").as_str())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loops_are_caught() {
        assert!(looks_like_loop("the the the the the the the the"));
        assert!(looks_like_loop("Thank you. Thank you. Thank you. Thank you. Thank you."));
    }

    #[test]
    fn real_sentences_pass() {
        assert!(!looks_like_loop("Remind me to send the invoice on Friday morning."));
        assert!(!looks_like_loop("yes yes yes"));
        assert!(!looks_like_loop(""));
    }

    #[test]
    fn one_language_is_pinned_two_are_not() {
        let l = |xs: &[&str]| xs.iter().map(|x| x.to_string()).collect::<Vec<_>>();
        assert_eq!(pinned_language(Family::Whisper, &l(&["es"])), Some("es".into()));
        assert_eq!(pinned_language(Family::Whisper, &l(&["es", "en"])), None);
        assert_eq!(pinned_language(Family::SenseVoice, &l(&["ja"])), Some("ja".into()));
        assert_eq!(pinned_language(Family::SenseVoice, &l(&["hi"])), None, "SenseVoice can't be told Hindi");
        assert_eq!(pinned_language(Family::Moonshine, &l(&["en"])), None, "one language already");
    }

    #[test]
    fn whisper_stock_phrases_only_on_faint_audio() {
        assert!(whisper_stock_phrase("Thanks for watching!", 400));
        assert!(!whisper_stock_phrase("Thanks for watching!", 4000));
        assert!(!whisper_stock_phrase("Thank you for the invoice.", 400));
    }

    #[test]
    fn families_are_detected_from_file_names() {
        let root = std::env::temp_dir().join(format!("bingsu-detect-{}", std::process::id()));
        let make = |dir: &str, files: &[&str]| {
            let d = root.join(dir);
            std::fs::create_dir_all(&d).unwrap();
            for f in files {
                std::fs::write(d.join(f), b"").unwrap();
            }
            d
        };
        let m = make("moon", &["encoder_model.ort", "decoder_model_merged.ort", "tokens.txt"]);
        let w = make("whis", &["base-encoder.int8.onnx", "base-decoder.int8.onnx", "base-tokens.txt"]);
        let t = make("para", &["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]);
        let s = make("sherpa-onnx-sense-voice-x", &["model.int8.onnx", "tokens.txt"]);
        assert_eq!(Family::detect(&m), Some(Family::Moonshine));
        assert_eq!(Family::detect(&w), Some(Family::Whisper));
        assert_eq!(Family::detect(&t), Some(Family::Transducer));
        assert_eq!(Family::detect(&s), Some(Family::SenseVoice));
        // int8 files win over full-precision ones.
        std::fs::write(w.join("base-encoder.onnx"), b"").unwrap();
        assert!(pick(&w, |n| n.contains("-encoder.")).unwrap().ends_with("base-encoder.int8.onnx"));
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Needs the dev models (app/scripts/fetch-models.sh); skipped when they're missing.
    #[test]
    fn transcribes_the_test_wav() {
        let dir = crate::models_dir_for_tests().join("moonshine-base-en");
        if !dir.exists() {
            eprintln!("skipped: no models at {}", dir.display());
            return;
        }
        let stt = Stt::load(&dir, Family::Moonshine, "Moonshine base", None).expect("load");
        let wave = sherpa_onnx::Wave::read(&dir.join("test_wavs/0.wav").to_string_lossy()).expect("wav");
        let text = stt.transcribe(wave.samples(), wave.sample_rate() as u32);
        assert!(!text.is_empty(), "empty transcript");
        assert!(!looks_like_loop(&text));
    }
}
