# Security

## Reporting a problem

Please don't open a public issue for a security problem. [Report it privately](https://github.com/nrndev/bingsu/security/advisories/new) instead, through GitHub's private vulnerability reporting (**Security → Report a vulnerability** on this repository). Only the maintainer sees it.

Say what you found, how to reproduce it, and which version and OS you used. You'll get a reply within a week. Once a fix is released, you'll be credited in the release notes if you'd like to be.

## Checking a download

Each release lists the SHA-256 of every file in `SHA256SUMS.txt`, and GitHub signs where each one was built. To check that a file came from this repository's release workflow:

```sh
gh attestation verify Bingsu-mac-arm64.dmg --repo nrndev/bingsu
```

## Supported versions

Only the latest release gets fixes.

## What Bingsu protects

- **Your words stay on your computer.** Speech, notes, meetings and recordings never leave it unless you choose an online AI or send a bug report yourself.
- **The page can't do more than the app allows.** Text from meetings, calendars and AI answers is shown as text, never run. Rust commands check every id and path the page sends.
- **Downloads are checked.** Models and the AI engine come over HTTPS from a fixed list of hosts, with SHA-256 fingerprints checked before use.
- **The AI-app bridge is read-only and local.** It's a socket only your user account can open, and it can't change anything.
- **The calendar link is a secret.** It's kept in the OS keychain, never in a settings file or a log.
