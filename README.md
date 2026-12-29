# Chat para juízes

A private LLM chat that runs entirely in the browser: static files on GitHub Pages, no backend. Text goes straight from the browser to [OpenRouter](https://openrouter.ai) with your own API key, after being anonymised on your computer.

## Setup (about 10 minutes)

1. **Create a GitHub repository** (GitHub Pages on a free account requires it to be public; the code contains no secrets).
2. **Upload this folder** to the `main` branch. Include `.github`, but not `node_modules`, `dist` or `public/vendor` (GitHub Desktop skips them automatically).
3. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
4. Open the **Actions** tab and wait for *Publicar no GitHub Pages* to finish (run it manually if it did not start). The site address is shown on the run.
5. In [OpenRouter privacy settings](https://openrouter.ai/settings/privacy), turn **off** everything that allows training or prompt logging, including the "discount for logging" option. Add some credit, then create an API key at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys). Give the key a spending limit.
6. Open the site, paste the key, pick a model, and start.

The first message downloads the anonymisation model (about 300 MB), and the first recording downloads the speech model. Both are kept by the browser. Use a normal window, not a private one, or they are downloaded again each time.

## What leaves the computer

| Data | Where it goes |
| - | - |
| Anonymised text (message, history, file contents and names, personality) | OpenRouter and the model provider |
| Original files, images, audio, real names, API key, conversations | Stay in the browser (the key is sent only to OpenRouter) |
| Model downloads | Hugging Face (nothing is uploaded) |

Every request is sent with `provider: { data_collection: "deny" }` and, by default, Zero Data Retention. A Content Security Policy blocks connections to any other address. OpenRouter's `:batch` models are not offered, because their API accepts neither setting.

## Limits to know about

- **Anonymisation can miss things.** Keep "Rever o que vai ser enviado" on, and use "Ocultar também" for anything left visible.
- **Anonymisation is not secrecy.** The text still describes a real case.
- **Transcription and OCR make mistakes**, especially with telephone-quality audio. The model is told so.
- **Speed:** on a weak PC, transcribing hours of audio can take hours. Keep the tab open and the computer awake. "Boa" quality is more accurate and several times slower.
- Conversations are stored unencrypted in the browser profile. Use a Windows account that only you use.

## Development

```
npm install
npm run dev      # http://localhost:5173
npm test
npm run build    # output in dist/
```

To update DocCloak or other libraries: `npm update`, then `npm install @doccloak/core@latest`, run the tests and try one document before publishing.

Third-party licences include: DocCloak (Apache-2.0), BardS.ai EU PII (Apache-2.0), Whisper (MIT), pyannote segmentation (MIT), WeSpeaker (CC BY 4.0), Tesseract (Apache-2.0) and FFmpeg (GPL, via [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm)).
