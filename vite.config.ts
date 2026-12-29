import { defineConfig, type Plugin } from 'vite';

// Only these hosts can ever be contacted. Model weights come from Hugging Face; text goes to OpenRouter.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval' blob:",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' data: blob: https://openrouter.ai https://huggingface.co https://*.huggingface.co https://*.hf.co",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

const csp: Plugin = {
  name: 'csp',
  apply: 'build',
  transformIndexHtml: () => [
    { tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: CSP }, injectTo: 'head-prepend' },
  ],
};

// The ONNX Runtime binaries are served from vendor/; the copies the bundler emits are never requested.
const dropBundledOrt = (): Plugin => ({
  name: 'drop-bundled-ort',
  generateBundle(_, bundle) {
    for (const file of Object.keys(bundle)) if (/ort-wasm[^/]*\.wasm$/.test(file)) delete bundle[file];
  },
});

const isolation = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  base: './',
  plugins: [csp, dropBundledOrt()],
  worker: { format: 'es', plugins: () => [dropBundledOrt()] },
  build: { target: 'es2023', chunkSizeWarningLimit: 4000 },
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  server: { headers: isolation },
  preview: { headers: isolation },
});
