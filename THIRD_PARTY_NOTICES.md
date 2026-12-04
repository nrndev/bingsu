# Third-party notices

Bingsu is GPL-3.0-or-later (see `LICENSE`). It builds on the work below. Model licences are listed in
the app under Settings → Models and in `docs/PRD.md` section 14.

## Yogurt (layout, neutral colour tokens, practices)

Bingsu's interface copies Yogurt's shell, spacing and neutral colours, and several of its practices
(see `docs/PRD.md` Appendix G). <https://github.com/frigadehq/yogurt>

```
MIT License

Copyright (c) 2026 Frigade

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Libraries

- Tauri, rodio/cpal, serde, reqwest, tar, bzip2, sha2, fs4, sysinfo: MIT or Apache-2.0.
- sherpa-onnx (Next-gen Kaldi): Apache-2.0. Its static libraries include ONNX Runtime (MIT) and
  espeak-ng (GPL-3.0), which is why Bingsu is GPL-3.0.
- React: MIT. lucide-react icons: ISC. Fredoka font: SIL Open Font License 1.1 (via @fontsource/fredoka).

## Voices

- Juniper and Arlo: Kyutai voice donations, CC0 (<https://huggingface.co/kyutai/tts-voices>).
- Bria: from kyutai-labs/delayed-streams-modeling; check that repository's licence before sharing builds.
