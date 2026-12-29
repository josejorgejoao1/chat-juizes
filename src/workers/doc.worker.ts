/** Reading documents, OCR and personal data detection. Nothing here ever leaves the computer. */
import {
  createEngine,
  detectEntities,
  detectWithRegex,
  isProviderCached,
  memoryKV,
  readDocText,
  type CoreEnv,
  type DetectedEntity,
  type DocCloakEngine,
} from '@doccloak/core';
import { loadImageToCanvas, recognizeCanvasLines, releaseOcrWorker } from '@doccloak/core/dom';
import { readPdf, type PdfExtraction, type RecognizeRegion } from '@doccloak/core/pdf';
import { PreTrainedTokenizer } from '@huggingface/transformers';
import { filterDetected, portugueseRules, tidyRules, type FilterOptions } from '../entities';
import { UserError } from '../errors';
import { isCached, modelCache } from '../model-cache';
import type { AnonModel, Progress } from '../types';
import { serve, threads } from './serve';

interface Base {
  base: string;
}

function environment(base: string): CoreEnv {
  return {
    kv: memoryKV(),
    modelCache,
    fetch: (input, init) => fetch(input, init),
    wasm: { paths: `${base}vendor/ort-dc/`, numThreads: threads() },
    buildTokenizer: (json, config) => new PreTrainedTokenizer(json as object, config as object),
  };
}

let engine: DocCloakEngine | undefined;
let engineModel: AnonModel | undefined;

async function loadEngine(base: string, model: AnonModel, progress: Progress): Promise<DocCloakEngine> {
  if (engine && engineModel === model) return engine;
  await engine?.release();
  const env = environment(base);
  const cached = await isProviderCached({ has: isCached, delete: modelCache.delete }, model);
  const label = cached
    ? 'A carregar o modelo de anonimização…'
    : 'A descarregar o modelo de anonimização (só na primeira vez)…';
  progress(label);
  const next = createEngine(env, { providerId: model, regexEnabled: false });
  const unsubscribe = next.onDownloadProgress(({ loaded, total }) => progress(label, total ? loaded / total : undefined));
  try {
    await next.preload();
  } finally {
    unsubscribe();
  }
  engine = next;
  engineModel = model;
  return next;
}

async function detect(
  payload: Base & FilterOptions & { texts: string[]; model: AnonModel },
  progress: Progress,
): Promise<DetectedEntity[][]> {
  const active = await loadEngine(payload.base, payload.model, progress);
  const total = payload.texts.reduce((sum, t) => sum + t.length, 0) || 1;
  const results: DetectedEntity[][] = [];
  let done = 0;
  for (const text of payload.texts) {
    progress('A anonimizar…', done / total);
    const model = await active.detect(text, undefined, (p) => progress('A anonimizar…', (done + p * text.length) / total));
    // DocCloak's own patterns are run here so their matches can be corrected first.
    const rules = [...tidyRules(text, detectWithRegex(text, 'pt')), ...portugueseRules(text)];
    results.push(filterDetected(detectEntities(text, model, rules), payload));
    done += text.length;
  }
  return results;
}

function ocrAssets(base: string) {
  return {
    workerPath: `${base}vendor/tesseract/worker.min.js`,
    corePath: `${base}vendor/tesseract/core`,
    langPath: `${base}vendor/lang`,
  };
}

/** Text of each image, or null when nothing legible was found. */
async function ocr(payload: Base & { images: Blob[] }, progress: Progress): Promise<(string | null)[]> {
  const assets = ocrAssets(payload.base);
  const results: (string | null)[] = [];
  try {
    for (const [i, image] of payload.images.entries()) {
      progress(
        payload.images.length > 1 ? `A ler imagens (OCR): ${i + 1} de ${payload.images.length}…` : 'A ler a imagem (OCR)…',
        payload.images.length > 1 ? i / payload.images.length : undefined,
      );
      let canvas;
      try {
        canvas = await loadImageToCanvas(image);
      } catch {
        results.push(null);
        continue;
      }
      const lines = await recognizeCanvasLines(canvas, 'pt', assets, undefined, { wholePage: true });
      const words = lines.flatMap((l) => l.words);
      const confident = words.filter((w) => (w.confidence ?? 100) >= 45).length;
      // Photos and drawings yield scattered low-confidence noise.
      const legible = confident >= 3 || (confident > 0 && confident >= words.length / 2);
      results.push(legible ? lines.map((l) => l.words.map((w) => w.text).join(' ')).join('\n') : null);
    }
  } finally {
    await releaseOcrWorker();
  }
  return results;
}

const listPages = (pages: number[]) =>
  pages.length === 1
    ? `página ${pages[0]}`
    : `páginas ${pages.slice(0, -1).join(', ')} e ${pages[pages.length - 1]}`;

const PDF_ERRORS: Record<string, string> = {
  encrypted: 'O PDF está protegido por palavra-passe.',
  'too-large': 'O PDF é demasiado grande (máximo 200 MB ou 1000 páginas). Divida-o em partes.',
  'invalid-package': 'O ficheiro não é um PDF válido ou está danificado.',
};

async function pdf(
  payload: Base & { file: Blob; ocr: boolean },
  progress: Progress,
): Promise<{ text: string; notes: string[]; ocr: boolean }> {
  const { base } = payload;
  const assets = ocrAssets(base);
  let ocrFailed = false;
  const recognise: RecognizeRegion = async (canvas, region, dpi) => {
    try {
      const source = canvas as OffscreenCanvas;
      const width = Math.max(1, Math.round(region.x1 - region.x0));
      const height = Math.max(1, Math.round(region.y1 - region.y0));
      const crop = new OffscreenCanvas(width, height);
      crop.getContext('2d')!.drawImage(source, region.x0, region.y0, width, height, 0, 0, width, height);
      const wholePage = width >= source.width && height >= source.height;
      return await recognizeCanvasLines(crop, 'pt', assets, dpi, { wholePage });
    } catch (error) {
      console.error(error);
      ocrFailed = true;
      return [];
    }
  };

  progress('A ler o PDF…');
  let extraction: PdfExtraction;
  try {
    extraction = await readPdf(payload.file, {
      assets: {
        pdfjsWorkerUrl: `${base}vendor/pdfjs/pdf.worker.min.mjs`,
        cMapUrl: `${base}vendor/pdfjs/cmaps/`,
        standardFontDataUrl: `${base}vendor/pdfjs/standard_fonts/`,
        wasmUrl: `${base}vendor/pdfjs/wasm/`,
      },
      maxBytes: 200 * 1024 * 1024,
      maxPages: 1000,
      recognizeText: payload.ocr ? recognise : undefined,
      onOcrProgress: (done, total) =>
        progress(`A ler páginas digitalizadas (OCR): ${done} de ${total}…`, total ? done / total : undefined),
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code && PDF_ERRORS[code]) throw new UserError(PDF_ERRORS[code]);
    throw error;
  } finally {
    await releaseOcrWorker();
  }

  const unread: number[] = [];
  const unreadImages: number[] = [];
  let usedOcr = false;
  const pages: string[] = [];
  for (const page of extraction.pages) {
    const body = extraction.plainText.slice(page.textStart, page.textEnd).trim();
    const whole = page.ocrText || (page.ocrWholePage ?? 0) > 0;
    const partial = (page.ocrReadWords ?? 0) > 0;
    if (!payload.ocr && page.ocrMissingLines) unreadImages.push(page.index + 1);
    if (!body) {
      if (page.imageOnly) unread.push(page.index + 1);
      continue;
    }
    usedOcr ||= whole || partial;
    const origin = whole ? ' (texto obtido por OCR)' : partial ? ' (parte do texto obtida por OCR)' : '';
    pages.push(`--- Página ${page.index + 1}${origin} ---\n${body}`);
  }

  const notes: string[] = [];
  if (unread.length) {
    const reason = !payload.ocr ? 'OCR desativado' : ocrFailed ? 'o OCR falhou' : 'sem texto legível';
    notes.push(`Não foi lida a ${listPages(unread)} (${reason}).`);
  }
  if (unreadImages.length) notes.push(`Há texto em imagens não lido na ${listPages(unreadImages)} (OCR desativado).`);
  if (extraction.unredactable.some((u) => u.kind === 'undecodable-text')) {
    notes.push('Algum texto do PDF não pôde ser descodificado.');
  }
  return { text: pages.join('\n\n'), notes, ocr: usedOcr };
}

async function doc(payload: { file: Blob }): Promise<string> {
  try {
    return readDocText(await payload.file.arrayBuffer());
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'encrypted') throw new UserError('O documento está protegido por palavra-passe.');
    throw new UserError('Não foi possível ler este .doc. Abra-o no Word e guarde-o como .docx.');
  }
}

serve({ detect, ocr, pdf, doc }, 'Não foi possível processar o conteúdo neste computador.');
