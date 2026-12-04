<p align="center"><a href="https://github.com/nrndev/bingsu/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/app/readme-meeting-dark.webp"><img src="site/assets/app/readme-meeting-light.webp" width="880" alt="Bingsu recording a design review, with both sides of the call written down as it goes."></picture></a></p>

<div align="center"><strong>Bingsu</strong></div>
<div align="center">Voice typing, notes and meeting transcripts that stay on your computer.<br />Free and open source, for Mac, Windows and Linux.</div>
<br />
<div align="center">
<a href="https://github.com/nrndev/bingsu/releases/latest">Download</a>
<span> · </span>
<a href="https://github.com/nrndev/bingsu/issues/new">Report a bug</a>
<span> · </span>
<a href="SECURITY.md">Security</a>
</div>

## Introduction

Hold a key, talk, and Bingsu types what you said into any app. It also writes down your notes and both sides of your calls, reads text back to you in a voice you pick, and answers questions about your meetings with sources.

## Why

What you say should stay yours. Bingsu writes down speech on your computer, so your voice, notes and meetings never go to a server. There's no account and no telemetry. Bingsu goes online only for downloads you start, the calendar link you paste, and an online AI if you choose one.

## Download

Bingsu is free for [Mac](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-mac-arm64.dmg) (Apple Silicon), [Windows](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-windows-x64-setup.exe) and Linux ([AppImage](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.AppImage) or [.deb](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-amd64.deb)).

<details><summary>Bingsu isn't code-signed yet, so the first launch needs one extra step</summary>

- **Mac:** macOS says it can't check Bingsu for malware. Open System Settings → Privacy & Security, scroll down and click **Open Anyway**.
- **Windows:** SmartScreen says it protected your PC. Click **More info**, then **Run anyway**.
- **Linux:** make the AppImage executable (`chmod +x Bingsu-linux-x86_64.AppImage`), or install the .deb.

</details>

## What it does

- **Dictate anywhere.** Hold ⌘B on a Mac or Ctrl+Shift+Space on Windows and Linux, talk, let go. Your words land where the cursor is.
- **Your words.** Add names and terms so they're spelled right.
- **Your tone.** Optionally, per app, a local AI tidies what you dictate. ⌘Z brings your own words back.
- **Notes.** Say or type a note. Read aloud reads it back in the voice you pick, and you can save the speech as a file.
- **Meetings.** Bingsu records your microphone and your computer's sound, and writes down both sides as the call goes.
- **Recording offers.** When Zoom, Teams, Webex, FaceTime, Slack, Discord, WhatsApp, or Meet in a browser takes the microphone, Bingsu offers to record. It stops by itself after the call ends.
- **Calendar.** Recordings take the meeting's name and who was there. On a Mac, Bingsu reads the Calendar app. On Windows and Linux, you paste your calendar's private iCal link.
- **Summaries and answers with sources.** Bingsu summarises meetings and answers questions across them, and each answer points to the lines it came from. It works with its own local model, Ollama, LM Studio, Claude Code or Codex.
- **Folders and search.** Keep things in folders, and find any note, meeting or dictation with ⌘K (Ctrl+K on Windows and Linux).
- **History.** Your dictations are kept for as long as you choose, so nothing is lost if it landed in the wrong window.
- **Markdown export.** Save a meeting's summary, notes and transcript as a `.md` file.
- **AI apps.** If you turn it on, Claude, Codex, Cursor and other apps on your computer can read your meetings and notes over MCP. They can't change anything.
- **Languages.** 18 speech models cover 81 languages. Read aloud has 23 voices in English, Hindi and Malayalam.

## How it works

1. **Listen.** Bingsu records your microphone and, during a call, the sound your computer plays.
2. **Write down.** [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) runs Moonshine, Parakeet, Whisper, SenseVoice or another model you pick.
3. **Summarise and ask.** A local Gemma 4 or gpt-oss model, or an AI you choose, writes summaries and answers.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/app/readme-ask-dark.webp"><img src="site/assets/app/readme-ask-light.webp" width="880" alt="Bingsu's Ask page answering “When is the launch?” with the meeting line it came from."></picture></p>

<details><summary>Where your notes, meetings, recordings, settings and models are stored</summary>

- Mac: `~/Library/Application Support/app.bingsu`
- Windows: `%LOCALAPPDATA%\app.bingsu`
- Linux: `~/.local/share/app.bingsu`

</details>

## FAQ

<details><summary><strong>What kind of computer do I need?</strong></summary>

<br>

> A Mac with Apple Silicon and macOS 13 or later, a 64-bit PC with Windows 10 or 11, or a 64-bit Linux computer like Ubuntu 22.04 or later. Dictation and transcripts run on any of them. A local AI for summaries needs 8 GB of memory, 16 GB for the better model, and 32 GB for the strongest one.

</details>

<details><summary><strong>Does Bingsu join my calls?</strong></summary>

<br>

> No. Bingsu records your microphone and the sound playing on your computer. Nothing joins or posts into the call, so tell the other people you're recording.

</details>

<details><summary><strong>Is Bingsu free?</strong></summary>

<br>

> Yes. It's free and open source under GPL-3.0-or-later, with no account.

</details>

<details><summary><strong>Does it work offline?</strong></summary>

<br>

> Yes. After you download the models you want, dictation, transcripts, Read aloud, and summaries with a local AI all work without internet.

</details>

<details><summary><strong>Can anyone read my notes, or train AI on them?</strong></summary>

<br>

> No. Bingsu has no server, so nothing you say or write reaches us. Logs hold timings and errors, never your words, and a bug report shows you everything before you send it. If you choose an online AI such as Claude Code or Codex for summaries, the text you ask about goes to that service.

</details>

<details><summary><strong>Are recordings saved?</strong></summary>

<br>

> Yes, by default. In **Settings → Meetings** you choose how long to keep meeting audio and note audio. Transcripts and notes always stay.

</details>

<details><summary><strong>Which models does Bingsu use?</strong></summary>

<br>

> Speech is written down by Moonshine, Parakeet TDT, Whisper, Distil-Whisper, SenseVoice and Omnilingual ASR, through sherpa-onnx. Read aloud uses Pocket TTS, Kokoro, Kitten or Piper voices. Local summaries use Gemma 4 E2B, Gemma 4 E4B or gpt-oss 20B. You pick them on first run, and each download is checked against a known SHA-256 fingerprint.

</details>

<details><summary><strong>How do I connect an AI app?</strong></summary>

<br>

> In **Settings → AI apps**, turn on access and copy the command into your app as a local MCP server. Access is off by default. Apps can read your meetings and notes but can't change them, and they may send what they read to their own AI. Bingsu listens on a socket in your data folder that only your account can open.

</details>

<details><summary><strong>Does it work on Linux with Wayland?</strong></summary>

<br>

> Partly. On Wayland, Ubuntu's default, the global shortcut and typing into other apps only work with apps running under XWayland. Recording from the app or the tray works everywhere, and an X11 session has everything. Calls are noticed through PulseAudio or PipeWire's Pulse layer.

</details>

<details><summary><strong>How do I check a download?</strong></summary>

<br>

> Each release has `SHA256SUMS.txt` and a signed build provenance for every file. With the GitHub CLI: `gh attestation verify Bingsu-mac-arm64.dmg --repo nrndev/bingsu`.

</details>

<details><summary><strong>How do I update?</strong></summary>

<br>

> There's no built-in updater yet. Download the new version from the [releases page](https://github.com/nrndev/bingsu/releases) and install it over the old one. Your notes and settings stay.

</details>

## Support

- [Report a bug](https://github.com/nrndev/bingsu/issues/new). Windows and Linux are new in 0.1.0, so reports help.
- [Report a security problem](SECURITY.md) privately.

## Development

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

Tests: `npm test`, `npx playwright test`, and `cargo test` in `app/src-tauri` (set `BINGSU_MODELS_DIR` to the models folder to include the model tests).

---

[GPL-3.0-or-later](LICENSE). Third-party licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
