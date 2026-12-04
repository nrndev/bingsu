# Building Bingsu

You need [Rust](https://rustup.rs) and Node 20 or later. On Linux, first install Tauri's packages and the sound libraries:

```bash
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libasound2-dev libpulse-dev libxdo-dev patchelf
```

Then, in this folder:

```bash
npm install
scripts/fetch-models.sh "$PWD/../dev-models"   # test models: Moonshine base and Pocket TTS, about 210 MB
npm run tauri dev                              # run it
npm run tauri build                            # the installer for this computer, in src-tauri/target/release/bundle/
```

## Tests

- `npm test`: the unit tests.
- `npx playwright test`: the browser tests, against a mock of the Rust side.
- `cargo test` in `src-tauri`. Set `BINGSU_MODELS_DIR` to the models folder to include the tests that run real models.
- `npm run security`: semgrep, osv-scanner and gitleaks.
