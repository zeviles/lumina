Files for "Spoken words" (subtitles written down from the English voices, `src/voice/`).

- `words.txt`: the 40,000 most used words in English film subtitles, most used first. From
  [FrequencyWords](https://github.com/hermitdave/FrequencyWords) by Hermit Dave (OpenSubtitles 2018), CC BY-SA 4.0.
- `pieces.txt`: the word pieces of the speech model, NVIDIA's
  [parakeet-tdt_ctc-110m](https://huggingface.co/nvidia/parakeet-tdt_ctc-110m), CC BY 4.0.
- `model.bin`: that model itself ([8-bit ONNX version](https://huggingface.co/VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8)),
  CC BY 4.0, changed by Lumina: its weights are rounded to 5 bits. Made by `scripts/pack-model.mjs`. Not in git.
- `ort.wasm.bin`: gzipped onnxruntime-web (MIT), put here by `scripts/voice-assets.mjs` when building. Not in git.
- `who.bin`: tells voices apart ("Who is speaking"): [WeSpeaker](https://github.com/wenet-e2e/wespeaker) voxceleb ResNet34-LM,
  CC BY 4.0, changed by Lumina: packed smaller by `scripts/pack-float.mjs`.

Files for "Foreign text in the picture" (`public/eyes/`, used by `src/eyes/`).

- `find.bin`, `read.bin`, `letters.txt`: [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) PP-OCRv5 mobile, text finding and
  reading, Apache 2.0, changed by Lumina: packed smaller by `scripts/pack-float.mjs`. They read Japanese, Chinese and Latin letters.
