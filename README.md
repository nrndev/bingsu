<p align="center"><a href="https://github.com/nrndev/bingsu/releases/latest"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/app/readme-meeting-dark.webp"><img src="site/assets/app/readme-meeting-light.webp" width="880" alt="Bingsu recording a design review, with both sides of the call written down as it goes."></picture></a></p>

<div align="center"><strong>Bingsu</strong></div>
<div align="center">Voice typing, notes and meetings that stay on your computer.<br />Free and open source, for Mac, Windows and Linux.</div>
<br />
<div align="center">
<a href="https://github.com/nrndev/bingsu/releases/latest">Download</a>
<span> · </span>
<a href="https://github.com/nrndev/bingsu/issues/new">Report a bug</a>
</div>

## Introduction

Hold a key, talk, and Bingsu types what you said into any app. It also writes down your notes and both sides of your calls, and answers questions about them with sources.

## Why

What you say should stay yours. Bingsu turns speech into text on your computer, with no account and no telemetry. It goes online only for downloads you start, your calendar link, and an online AI if you pick one.

## Download

Bingsu is free. Install it from a terminal:

**Mac** (Apple Silicon, macOS 13 or later), with [Homebrew](https://brew.sh):

```sh
brew install --cask nrndev/tap/bingsu
```

**Windows**, with [Scoop](https://scoop.sh):

```powershell
scoop bucket add nrndev https://github.com/nrndev/scoop-bucket
scoop install bingsu
```

**Linux**, which installs the right package for your distro and chip:

```sh
curl -fsSL https://github.com/nrndev/bingsu/releases/latest/download/install.sh | sh
```

Or download it: [Mac](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-mac-arm64.dmg) · [Windows](https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-windows-x64-setup.exe) · Linux, below.

<details><summary>Install on Linux step by step</summary>

<br>

Bingsu needs glibc 2.35 or later: Ubuntu 22.04, Debian 12, Fedora 36 or newer. These commands are for x86_64. On ARM64, use `Bingsu-linux-arm64.deb`, `Bingsu-linux-aarch64.rpm` or `Bingsu-linux-aarch64.AppImage`.

**Ubuntu, Debian, Mint, Pop!_OS**

```sh
curl -LO https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-amd64.deb
sudo apt install ./Bingsu-linux-amd64.deb
```

**Fedora**

```sh
curl -LO https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.rpm
sudo dnf install ./Bingsu-linux-x86_64.rpm
```

**openSUSE**

```sh
curl -LO https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.rpm
sudo zypper install --allow-unsigned-rpm ./Bingsu-linux-x86_64.rpm
```

**Arch, Manjaro, EndeavourOS** (x86_64 only; Arch on ARM uses the AppImage)

```sh
curl -LO https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.pkg.tar.zst
sudo pacman -U ./Bingsu-linux-x86_64.pkg.tar.zst
```

**Any other distro: the AppImage**

```sh
curl -LO https://github.com/nrndev/bingsu/releases/latest/download/Bingsu-linux-x86_64.AppImage
chmod +x Bingsu-linux-x86_64.AppImage
./Bingsu-linux-x86_64.AppImage
```

If the AppImage says FUSE is missing, install your distro's `fuse3` package.

**To remove Bingsu:** `sudo apt remove bingsu`, `sudo dnf remove bingsu`, `sudo zypper remove bingsu` or `sudo pacman -R bingsu`. For the AppImage, delete the file. Your notes stay in `~/.local/share/app.bingsu` until you delete that too.

</details>

<details><summary>Bingsu isn't code-signed yet, so the first launch of a downloaded file takes one extra step</summary>

- **Mac:** System Settings → Privacy & Security → **Open Anyway**.
- **Windows:** **More info** → **Run anyway**.

</details>

## What it does

- **Dictate anywhere.** Hold ⌘B (Ctrl+Shift+Space on Windows and Linux), talk, and your words land at the cursor.
- **Your words.** Names and terms you add are spelled right.
- **Your tone.** A local AI can tidy what you dictate, per app.
- **Notes.** Say or type a note, and Read aloud reads it back.
- **Meetings.** Bingsu records your mic and your computer's sound, and writes down both sides live.
- **Recording offers.** Bingsu offers to record when Zoom, Teams, Meet, Slack or another call app starts.
- **Calendar.** Recordings take the meeting's name and who was there.
- **Answers with sources.** Bingsu summarises meetings and answers questions across them, with links to the lines.
- **Folders and search.** Find any note, meeting or dictation with ⌘K.
- **Markdown export.** Save a meeting as a `.md` file.
- **AI apps.** When you turn it on, Claude, Codex and Cursor can read your notes over MCP.
- **Languages.** 18 speech models cover 81 languages.

## How it works

1. **Listen.** Bingsu records your mic and, during a call, your computer's sound.
2. **Write down.** [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) runs Whisper, Parakeet, Moonshine or another model you pick.
3. **Summarise and ask.** A local Gemma 4 or gpt-oss model, or Ollama, LM Studio, Claude Code or Codex.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="site/assets/app/readme-ask-dark.webp"><img src="site/assets/app/readme-ask-light.webp" width="880" alt="Bingsu's Ask page answering “When is the launch?” with the meeting line it came from."></picture></p>

<details><summary>Where your notes, meetings, settings and models are stored</summary>

- Mac uses `~/Library/Application Support/app.bingsu`.
- Windows uses `%LOCALAPPDATA%\app.bingsu`.
- Linux uses `~/.local/share/app.bingsu`.

</details>

## FAQ

<details><summary><strong>What kind of computer do I need?</strong></summary>

<br>

> A Mac with Apple Silicon and macOS 13 or later, Windows 10 or 11 (64-bit), or Linux on x86_64 or ARM64 with glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 36 or newer). Local summaries need 8 GB of memory, and 16 GB for the better model.

</details>

<details><summary><strong>Does Bingsu join my calls?</strong></summary>

<br>

> No. It records your mic and your computer's sound, so let others know you're recording.

</details>

<details><summary><strong>Is Bingsu free?</strong></summary>

<br>

> Yes. It's open source under GPL-3.0-or-later, with no account.

</details>

<details><summary><strong>Does it work offline?</strong></summary>

<br>

> Yes. Once its models are downloaded, everything runs offline unless you pick an online AI.

</details>

<details><summary><strong>Can anyone read my notes, or train AI on them?</strong></summary>

<br>

> No. Bingsu has no server, and logs never hold your words.

</details>

<details><summary><strong>Which models does Bingsu use?</strong></summary>

<br>

> Moonshine, Parakeet, Whisper, SenseVoice and Omnilingual ASR for speech; Pocket TTS, Kokoro, Kitten and Piper for Read aloud; Gemma 4 and gpt-oss for summaries. Each download is checked against its SHA-256.

</details>

<details><summary><strong>How do I connect an AI app?</strong></summary>

<br>

> Turn on **Settings → AI apps** and add the command it gives you as a local MCP server. Apps can read but not change anything, over a socket only your account can open.

</details>

<details><summary><strong>Does it work on Linux with Wayland?</strong></summary>

<br>

> Partly. The shortcut and typing into other apps only reach XWayland apps. An X11 session has everything.

</details>

<details><summary><strong>How do I check a download?</strong></summary>

<br>

> Compare it with `SHA256SUMS.txt` on the release, or run `gh attestation verify <file> --repo nrndev/bingsu`.

</details>

<details><summary><strong>How do I update?</strong></summary>

<br>

> With Homebrew, `brew upgrade bingsu`. With Scoop, `scoop update bingsu`. On Linux, run the install command again. If you downloaded a file, install the new version from [Releases](https://github.com/nrndev/bingsu/releases) over the old one. Your notes stay.

</details>

## Support

- [Report a bug](https://github.com/nrndev/bingsu/issues/new)
- [Report a security problem](SECURITY.md)

## Development

- [Build and run locally](app/README.md)

---

[GPL-3.0-or-later](LICENSE). Third-party licences are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
