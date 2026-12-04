#!/usr/bin/env bash
# Dev and CI only: downloads the two Phase 1 models and verifies them.
# Users pick and download models inside the app (Phase 2).
# Usage: fetch-models.sh [destination]   (CI passes a folder and sets BINGSU_MODELS_DIR to it)
set -euo pipefail
DEST="${1:-$HOME/Library/Application Support/app.bingsu/models}"
mkdir -p "$DEST" && cd "$DEST"
BASE=https://github.com/k2-fsa/sherpa-onnx/releases/download
# sha256sum on Linux and Windows (Git Bash), shasum on the Mac.
check() { if command -v sha256sum >/dev/null; then sha256sum -c -; else shasum -a 256 -c -; fi; }

fetch() { # release-tag  archive-stem  folder  sha256
  [ -d "$3" ] && return
  curl -fSL -o "$2.tar.bz2" "$BASE/$1/$2.tar.bz2"
  echo "$4  $2.tar.bz2" | check
  tar xjf "$2.tar.bz2" && rm "$2.tar.bz2"
  mv "$2" "$3"
}

fetch asr-models sherpa-onnx-moonshine-base-en-quantized-2026-02-27 moonshine-base-en \
  43232c1d13013d37317163baec3135bd771a186a4356f28c889bab453bb0e891
# Repacked upstream on 2026-11-21 with only its README's licence line changed (sherpa-onnx 1157b620).
fetch tts-models sherpa-onnx-pocket-tts-int8-2026-01-26 pocket-tts \
  f4da7c7bd465f7b91e89191487fe90504396a51d6f0bcf94d0787633e2657293

# Voices: bria from the package, plus two CC0 clips from Kyutai's voice donations (P0.5).
mkdir -p pocket-tts/voices
[ -f pocket-tts/voices/bria.wav ] || cp pocket-tts/test_wavs/bria.wav pocket-tts/voices/
VOICES=https://huggingface.co/kyutai/tts-voices/resolve/main/voice-donations
voice() { # name  donation-id  sha256
  [ -f "pocket-tts/voices/$1.wav" ] && return
  curl -fSL -o "pocket-tts/voices/$1.wav" "$VOICES/$2_enhanced.wav"
  echo "$3  pocket-tts/voices/$1.wav" | check
}
voice juniper 0a67 f3d11f89eb6ee77ca0ab1ceed734755d0fff3d2791050cb4fe20428e0f6a76b3
voice arlo 1410 e566765a7053fbdcb113bd9ba104bfe186c4321a2e243c598380cdc7af01213d
