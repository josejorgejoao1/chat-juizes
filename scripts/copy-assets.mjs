// Copies the runtime files the browser loads at run time (WASM, workers, OCR data) into public/vendor.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const out = join(root, 'public', 'vendor');

rmSync(out, { recursive: true, force: true });

function copy(from, to) {
  if (!existsSync(from)) throw new Error(`Missing file: ${from}`);
  mkdirSync(dirname(to), { recursive: true });
  cpSync(from, to, { recursive: true });
}

// Transformers.js pins its own ONNX Runtime version, so each engine gets its own copy.
function ortDir(pkg) {
  const nested = join(nm, pkg, 'node_modules', 'onnxruntime-web', 'dist');
  return existsSync(nested) ? nested : join(nm, 'onnxruntime-web', 'dist');
}
// DocCloak's models use the plain build; Transformers.js uses the one that can drive the graphics card.
for (const [pkg, dir, base] of [
  ['@doccloak/core', 'ort-dc', 'ort-wasm-simd-threaded'],
  ['@huggingface/transformers', 'ort-tjs', 'ort-wasm-simd-threaded.asyncify'],
]) {
  for (const ext of ['mjs', 'wasm']) copy(join(ortDir(pkg), `${base}.${ext}`), join(out, dir, `${base}.${ext}`));
}

copy(join(nm, 'tesseract.js', 'dist', 'worker.min.js'), join(out, 'tesseract', 'worker.min.js'));
const core = join(nm, 'tesseract.js-core');
for (const f of readdirSync(core).filter((f) => /^tesseract-core.*lstm.*\.(js|wasm)$/.test(f))) {
  copy(join(core, f), join(out, 'tesseract', 'core', f));
}
for (const lang of ['por', 'eng']) {
  copy(
    join(nm, '@tesseract.js-data', lang, '4.0.0_best_int', `${lang}.traineddata.gz`),
    join(out, 'lang', `${lang}.traineddata.gz`),
  );
}

const pdfjs = join(nm, 'pdfjs-dist');
copy(join(pdfjs, 'legacy', 'build', 'pdf.worker.min.mjs'), join(out, 'pdfjs', 'pdf.worker.min.mjs'));
for (const dir of ['cmaps', 'standard_fonts', 'wasm']) copy(join(pdfjs, dir), join(out, 'pdfjs', dir));

for (const f of ['ffmpeg-core.js', 'ffmpeg-core.wasm']) {
  copy(join(nm, '@ffmpeg', 'core', 'dist', 'esm', f), join(out, 'ffmpeg', f));
}

console.log('Runtime files copied to public/vendor');
