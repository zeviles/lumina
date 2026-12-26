Files for "Spoken words" (subtitles written down from the English voices, `src/voice/`).

- `words.txt`: the 40,000 most used words in English film subtitles, most used first. From
  [FrequencyWords](https://github.com/hermitdave/FrequencyWords) by Hermit Dave (OpenSubtitles 2018), CC BY-SA 4.0.
- `pieces.txt`: the word pieces of the speech model, NVIDIA's
  [parakeet-tdt_ctc-110m](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m), CC BY 4.0. The model itself (132 MB) is
  downloaded by the app when someone turns this on.
- `ort.wasm.bin`: gzipped onnxruntime-web (MIT), put here by `scripts/voice-assets.mjs` when building. Not in git.
