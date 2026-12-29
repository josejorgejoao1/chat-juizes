/** Turns an uploaded file into text on this computer. */
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { readDocx, readXlsx } from '@doccloak/core/dom';
import { BLOCK_SECONDS, RATE, decodeAudio } from './audio';
import { CancelledError, UserError } from './errors';
import type { Extraction, FileKind, Progress, Settings } from './types';
import { WorkerClient } from './worker-client';

const KINDS: Array<[FileKind, RegExp]> = [
  ['pdf', /\.pdf$/i],
  ['docx', /\.docx$/i],
  ['doc', /\.doc$/i],
  ['xlsx', /\.xlsx$/i],
  ['image', /\.(png|jpe?g|webp|bmp|gif)$/i],
  ['audio', /\.(mp3|wav|m4a|aac|ogg|oga|opus|flac|wma|amr|aiff?|mp4|m4v|mov|webm|mkv|avi|wmv|3gp)$/i],
  ['text', /\.(txt|md|csv|tsv|json|xml|log)$/i],
];

export const detectKind = (name: string): FileKind | null => KINDS.find(([, pattern]) => pattern.test(name))?.[0] ?? null;

export function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1252').decode(buffer);
  }
}

export const base = () => new URL(import.meta.env.BASE_URL, location.href).href;

export const docWorker = new WorkerClient(
  () => new Worker(new URL('./workers/doc.worker.ts', import.meta.url), { type: 'module' }),
);
const sttWorker = new WorkerClient(
  () => new Worker(new URL('./workers/stt.worker.ts', import.meta.url), { type: 'module' }),
);
let ffmpeg: FFmpeg | undefined;

export function cancelExtraction(): void {
  docWorker.terminate();
  sttWorker.terminate();
  ffmpeg?.terminate();
  ffmpeg = undefined;
}

const result = (kind: FileKind, text: string, extra: Partial<Extraction> = {}): Extraction => ({
  kind,
  text: text.trim(),
  notes: [],
  ocr: false,
  speech: false,
  ...extra,
});

const count = (n: number, singular: string, plural: string) => `${n} ${n === 1 ? singular : plural}`;

async function word(file: File, settings: Settings, progress: Progress): Promise<Extraction> {
  progress('A ler o documento…');
  const document = await readDocx(file);
  const notes: string[] = [];
  const parts = [document.plainText];
  let usedOcr = false;

  const media = Object.values(document.zip.files).filter((f) => !f.dir && f.name.startsWith('word/media/'));
  const pictures = media.filter((f) => /\.(png|jpe?g|gif|bmp|webp)$/i.test(f.name));
  const unsupported = media.length - pictures.length;
  const images: Blob[] = [];
  for (const picture of pictures) {
    const bytes = await picture.async('uint8array');
    // Bullets and separator lines.
    if (bytes.length > 2000) images.push(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  }
  if (images.length && settings.ocr) {
    const texts = await docWorker.call<(string | null)[]>('ocr', { base: base(), images }, progress);
    texts.forEach((text, i) => {
      if (!text) return;
      usedOcr = true;
      parts.push(`[Texto obtido por OCR da imagem ${i + 1} do documento]\n${text}`);
    });
    const blank = texts.filter((t) => !t).length;
    if (blank) notes.push(`${count(blank, 'imagem sem texto legível.', 'imagens sem texto legível.')}`);
  } else if (images.length) {
    notes.push(`${count(images.length, 'imagem não lida', 'imagens não lidas')} (OCR desativado).`);
  }
  if (unsupported) notes.push(`${count(unsupported, 'imagem', 'imagens')} em formato não suportado.`);
  if (document.unredactable.length) notes.push('Os objetos incorporados no documento não foram lidos.');
  if (document.warnings.length) notes.push('Algumas partes do documento não puderam ser lidas.');
  return result('docx', parts.join('\n\n'), { notes, ocr: usedOcr });
}

async function spreadsheet(file: File): Promise<Extraction> {
  const book = await readXlsx(file);
  const notes = book.unredactable.length ? ['Os objetos incorporados na folha não foram lidos.'] : [];
  return result('xlsx', book.plainText, { notes });
}

async function recording(file: File, settings: Settings, progress: Progress): Promise<Extraction> {
  // The two sets of models do not fit comfortably in a small computer's memory together.
  docWorker.terminate();
  const { notes } = await sttWorker.call<{ notes: string[] }>(
    'load',
    { base: base(), model: settings.sttModel, speakers: settings.speakers, webgpu: settings.webgpu },
    progress,
  );
  ffmpeg = new FFmpeg();
  const decoder = ffmpeg;
  progress('A ler o áudio…');
  const started = Date.now();
  try {
    await decodeAudio(decoder, base(), file, async (samples, offset, duration) => {
      const seconds = samples.length / RATE;
      await sttWorker.call(
        'block',
        { samples, final: false },
        (_, ratio = 0) => {
          const done = offset + ratio * seconds;
          const total = duration ?? offset + BLOCK_SECONDS;
          const elapsed = (Date.now() - started) / 1000;
          const left = done > 60 ? Math.ceil((elapsed / done) * (total - done) / 60) : 0;
          progress(
            `A transcrever: ${Math.floor(done / 60)}${duration ? ` de ${Math.ceil(duration / 60)}` : ''} min de áudio${left && duration ? ` (faltam cerca de ${left} min)` : ''}…`,
            duration ? done / duration : undefined,
          );
        },
        [samples.buffer],
      );
    });
    await sttWorker.call('block', { samples: new Float32Array(0), final: true });
    progress('A organizar a transcrição…');
    const text = await sttWorker.call<string>('finish', {});
    return result('audio', text, { notes, speech: true });
  } finally {
    sttWorker.terminate();
    decoder.terminate();
    ffmpeg = undefined;
  }
}

/** Throws a UserError when nothing at all can be read. */
export async function extractFile(file: File, settings: Settings, progress: Progress): Promise<Extraction> {
  const kind = detectKind(file.name);
  if (!kind) throw new UserError('Formato não suportado.');
  let extraction: Extraction;
  try {
    if (kind === 'text') {
      extraction = result(kind, decodeText(await file.arrayBuffer()));
    } else if (kind === 'pdf') {
      const pdf = await docWorker.call<{ text: string; notes: string[]; ocr: boolean }>(
        'pdf',
        { base: base(), file, ocr: settings.ocr },
        progress,
      );
      extraction = result(kind, pdf.text, pdf);
    } else if (kind === 'docx') {
      extraction = await word(file, settings, progress);
    } else if (kind === 'doc') {
      progress('A ler o documento…');
      extraction = result(kind, await docWorker.call<string>('doc', { file }, progress));
    } else if (kind === 'xlsx') {
      extraction = await spreadsheet(file);
    } else if (kind === 'image') {
      if (!settings.ocr) throw new UserError('A imagem não foi lida porque o OCR está desativado.');
      const [text] = await docWorker.call<(string | null)[]>('ocr', { base: base(), images: [file] }, progress);
      if (!text) throw new UserError('Não foi encontrado texto legível na imagem.');
      extraction = result(kind, text, { ocr: true });
    } else {
      extraction = await recording(file, settings, progress);
    }
  } catch (error) {
    if (error instanceof CancelledError || error instanceof UserError) throw error;
    console.error(error);
    throw new UserError(
      (error as Error).name === 'UnsupportedDocumentError'
        ? 'O documento está danificado ou num formato não suportado. Guarde-o novamente como .docx ou .xlsx.'
        : 'Não foi possível ler o ficheiro.',
    );
  }
  if (!extraction.text) throw new UserError(extraction.notes.join(' ') || 'O ficheiro não tem texto legível.');
  return extraction;
}
