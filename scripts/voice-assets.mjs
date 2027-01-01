// Puts the engine of "Spoken words" (onnxruntime-web, 15 MB) into public/voice, packed to 4 MB, and the speech model next
// to it. The app unpacks them itself. Named .bin because Android's packager treats .gz files specially.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { packFloats } from './pack-float.mjs';
import { packModel } from './pack-model.mjs';

const from = new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', import.meta.url);
const to = new URL('../public/voice/ort.wasm.bin', import.meta.url);
const old = fs.statSync(to, { throwIfNoEntry: false });
if (!old || old.mtimeMs < fs.statSync(from).ctimeMs) {
  fs.mkdirSync(new URL('.', to), { recursive: true });
  fs.writeFileSync(to, zlib.gzipSync(fs.readFileSync(from), { level: 9 }));
}
await packModel();
await packFloats();
