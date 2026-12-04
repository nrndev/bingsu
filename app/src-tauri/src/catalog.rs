//! The model catalog (P2.1), compiled in from catalog.json. scripts/sync-catalog.mjs regenerates it.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    Speech,
    Voice,
    /// The llama.cpp server that runs notes models (Phase 7).
    Engine,
    /// Notes models: summaries and answers (Phase 7).
    Llm,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VoiceMeta {
    pub name: String,
    /// Speaker id, for multi-speaker models (Kokoro, Kitten, Piper).
    #[serde(default)]
    pub sid: Option<i32>,
    /// Reference clip, for Pocket TTS.
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub lang: Option<String>,
}

/// A small file fetched after unpacking (Pocket TTS's CC0 voice clips).
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Extra {
    pub path: String,
    pub url: String,
    pub sha256: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CopyStep {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Entry {
    pub id: String,
    pub role: Role,
    pub name: String,
    pub family: String,
    pub languages: Vec<String>,
    pub description: String,
    pub license: String,
    pub speed: String,
    pub curated: bool,
    pub url: String,
    pub archive_dir: String,
    pub bytes: u64,
    /// None for older GitHub assets without a digest; those are checked by exact size.
    pub sha256: Option<String>,
    pub voices: Vec<VoiceMeta>,
    pub extras: Vec<Extra>,
    pub copy: Vec<CopyStep>,
    pub has_speed: bool,
    pub note: Option<String>,
    /// Notes models: the memory they need (Yogurt budgets 70% of RAM on Apple Silicon).
    #[serde(default)]
    pub min_ram_gb: Option<u32>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Picks {
    pub recommended: String,
    pub faster: String,
    pub accurate: String,
    pub voice: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Catalog {
    pub synced: String,
    pub models: Vec<Entry>,
    pub picks: HashMap<String, Picks>,
}

/// The catalog, with only this OS's build of the notes engine.
pub fn catalog() -> &'static Catalog {
    static CATALOG: OnceLock<Catalog> = OnceLock::new();
    CATALOG.get_or_init(|| {
        let mut c: Catalog = serde_json::from_str(include_str!("../catalog.json")).expect("catalog.json is valid");
        c.models.retain(|m| m.role != Role::Engine || m.id == crate::llm::ENGINE_ID);
        c
    })
}

pub fn find(id: &str) -> Option<&'static Entry> {
    catalog().models.iter().find(|m| m.id == id)
}

/// The picks for a language, falling back to the "*" row. (The UI reads catalog().picks directly.)
#[cfg(test)]
pub fn picks_for(lang: &str) -> &'static Picks {
    let c = catalog();
    c.picks.get(lang).or_else(|| c.picks.get("*")).expect("catalog has a * pick")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_entry_is_complete() {
        for m in &catalog().models {
            assert!(m.bytes > 0, "{}: bytes", m.id);
            assert!(!m.languages.is_empty(), "{}: languages", m.id);
            assert!(!m.license.is_empty(), "{}: license", m.id);
            let host = m.url.trim_start_matches("https://").split('/').next().unwrap_or("");
            assert!(m.url.starts_with("https://") && crate::downloads::host_allowed(host), "{}: url host {host}", m.id);
            if let Some(h) = &m.sha256 {
                assert_eq!(h.len(), 64, "{}: sha256", m.id);
            }
            if m.role == Role::Voice {
                assert!(!m.voices.is_empty(), "{}: voices", m.id);
            }
            for e in &m.extras {
                assert_eq!(e.sha256.len(), 64, "{}: extra sha256", m.id);
            }
        }
    }

    #[test]
    fn ids_are_unique_and_picks_exist() {
        let c = catalog();
        let mut ids: Vec<&str> = c.models.iter().map(|m| m.id.as_str()).collect();
        ids.sort();
        let n = ids.len();
        ids.dedup();
        assert_eq!(n, ids.len(), "duplicate ids");
        for (lang, p) in &c.picks {
            for id in [&p.recommended, &p.faster, &p.accurate, &p.voice] {
                let m = find(id).unwrap_or_else(|| panic!("pick {id} for {lang} isn't in the catalog"));
                if lang != "*" && m.role == Role::Speech {
                    assert!(m.languages.iter().any(|l| l == lang), "{id} doesn't hear {lang}");
                }
            }
        }
    }

    #[test]
    fn every_build_has_its_notes_engine() {
        assert!(find(crate::llm::ENGINE_ID).is_some(), "this build's engine");
        let all: Catalog = serde_json::from_str(include_str!("../catalog.json")).unwrap();
        for id in ["llama-server-macos-arm64", "llama-server-windows-x64", "llama-server-linux-x64", "llama-server-linux-arm64"] {
            assert!(all.models.iter().any(|m| m.id == id && m.role == Role::Engine), "{id}");
        }
    }

    #[test]
    fn hindi_gets_models_that_hear_and_speak_hindi() {
        let p = picks_for("hi");
        assert!(find(&p.recommended).unwrap().languages.contains(&"hi".to_string()));
        assert!(find(&p.voice).unwrap().languages.contains(&"hi".to_string()));
    }
}
