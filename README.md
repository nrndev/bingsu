# Bingsu

Hold a key, talk, and Bingsu types what you said in any app. It also writes down your notes and meetings, and reads text back to you. Everything runs on your computer: no account, no cloud, no telemetry.

![Bingsu with a meeting open](site/assets/app/meeting.webp)

## Download

| | Download | Needs |
|---|---|---|
| Mac | [Bingsu-mac-arm64.dmg](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-mac-arm64.dmg) | Apple Silicon, macOS 13 or later |
| Windows | [Bingsu-windows-x64-setup.exe](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-windows-x64-setup.exe) | Windows 10 or 11, 64-bit |
| Linux | [Bingsu-linux-x86_64.AppImage](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.AppImage) or [.deb](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-amd64.deb) | Ubuntu 22.04 or similar, 64-bit |

Bingsu isn't code-signed yet, so the first launch needs one extra step:

- **Mac:** macOS says it can't check Bingsu for malware. Open System Settings → Privacy & Security, scroll down and click **Open Anyway**.
- **Windows:** SmartScreen says it protected your PC. Click **More info**, then **Run anyway**.
- **Linux:** make the AppImage executable (`chmod +x Bingsu-linux-x86_64.AppImage`), or install the .deb.

Each download's SHA-256 is in `SHA256SUMS.txt` on the release page.

## What it does

- **Dictate anywhere.** Hold the shortcut (⌘B on a Mac, Ctrl+Shift+Space on Windows and Linux), talk, let go. The words land where your cursor is.
- **Notes.** Say or type a note. Read aloud reads it back in the voice you pick.
- **Meetings.** Records your microphone and your computer's sound, and writes down both sides as the call goes. Bingsu offers to record when a call starts, and never joins or posts into a call.
- **Calendar.** Recordings take the meeting's name and who was there. On a Mac, Bingsu reads the Calendar app. On Windows and Linux, you paste your calendar's private iCal address.
- **Summaries and Ask.** With an AI you choose (Bingsu's own, or Ollama, LM Studio, Claude Code or Codex), Bingsu summarises meetings and answers questions about them.

Speech is written down by [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) models (Moonshine, Parakeet, Whisper, SenseVoice and others) and read aloud by Pocket TTS, Kokoro, Kitten or Piper voices. You pick and download them on first run.

## Privacy

- Your voice never leaves your computer. Speech is written down and read aloud locally.
- Bingsu goes online only for downloads you start (models and voices, from GitHub and Hugging Face, checked against known SHA-256 fingerprints), the calendar link you paste, and an online AI if you choose one.
- Logs hold timings and errors, never your words. A bug report shows you everything before you send it.

## Known limits in 0.1.0

- **Linux on Wayland** (Ubuntu's default): the global shortcut and typing into other apps only work with apps running under XWayland. Recording from the app or the tray works everywhere. An X11 session has everything.
- **Calls on Linux** are noticed through PulseAudio or PipeWire's Pulse layer.
- **No built-in updater yet.** New versions are announced on the [releases page](https://github.com/nrndev/bingsu/releases).
- Windows and Linux are new in 0.1.0. Please [report what goes wrong](https://github.com/nrndev/bingsu/issues/new).

## Build it

You need [Rust](https://rustup.rs) and Node 20 or later. On Linux, first install Tauri's packages and the sound libraries:

```bash
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libasound2-dev libpulse-dev libxdo-dev patchelf
```

Then:

```bash
cd app
npm install
scripts/fetch-models.sh "$PWD/../dev-models"   # test models: Moonshine base and Pocket TTS, about 210 MB
npm run tauri dev                              # run it
npm run tauri build                            # the installer for this computer, in src-tauri/target/release/bundle/
```

Tests: `npm test`, and `cargo test` in `app/src-tauri` (set `BINGSU_MODELS_DIR` to the models folder to include the model tests).

## Licence

GPL-3.0-or-later. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Security reports: see [SECURITY.md](SECURITY.md).
