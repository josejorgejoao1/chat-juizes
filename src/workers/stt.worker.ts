/**
 * Speech to text with speaker separation, fed in blocks so hours of audio fit in little memory:
 * pyannote finds speech and speaker changes, WeSpeaker tells voices apart, Whisper transcribes.
 */
import {
  AutoModel,
  AutoModelForAudioFrameClassification,
  AutoProcessor,
  env,
  pipeline,
  type AutomaticSpeechRecognitionPipeline,
} from '@huggingface/transformers';
import { UserError } from '../errors';
import { Voices, clusterText, packWindows, speechRegions, type Turn, type Utterance } from '../transcript';
import type { Progress, SttModel } from '../types';
import { serve, threads } from './serve';

const RATE = 16000;
const SEGMENT = 10 * RATE;

type Callable = (...args: unknown[]) => Promise<any>;

let transcriber: AutomaticSpeechRecognitionPipeline;
let segmentProcessor: any;
let segmenter: Callable;
let embeddingProcessor: Callable | undefined;
let embedder: Callable | undefined;

let voices = new Voices();
let utterances: Utterance[] = [];
let carry = new Float32Array(0);
let carryOffset = 0;

async function load(
  payload: { base: string; model: SttModel; speakers: boolean; webgpu: boolean },
  progress: Progress,
): Promise<{ notes: string[] }> {
  env.allowLocalModels = false;
  env.backends.onnx.wasm!.wasmPaths = `${payload.base}vendor/ort-tjs/`;
  env.backends.onnx.wasm!.numThreads = threads();

  const notes: string[] = [];
  const gpu = payload.webgpu && !!(await (navigator as any).gpu?.requestAdapter().catch(() => null));
  if (payload.webgpu && !gpu) notes.push('A placa gráfica não está disponível; foi usado o processador.');
  let size = payload.model;
  if (size === 'large-v3-turbo' && !gpu) {
    size = 'small';
    notes.push('O modelo grande exige placa gráfica; foi usado o modelo médio.');
  }

  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (event: any) => {
    if (event.status !== 'progress' || !event.total) return;
    files.set(`${event.name}/${event.file}`, event);
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    progress('A preparar a transcrição (a descarregar só na primeira vez)…', loaded / total);
  };

  progress('A preparar a transcrição (na primeira vez descarrega o modelo)…');
  const whisper = (useGpu: boolean) =>
    pipeline('automatic-speech-recognition', `onnx-community/whisper-${size}`, {
      device: useGpu ? 'webgpu' : 'wasm',
      dtype: useGpu
        ? { encoder_model: size === 'large-v3-turbo' ? 'q4' : 'fp32', decoder_model_merged: 'q4' }
        : 'q8',
      progress_callback,
    });
  try {
    transcriber = await whisper(gpu);
  } catch (error) {
    if (!gpu) throw error;
    console.error(error);
    notes.push('Não foi possível usar a placa gráfica; foi usado o processador.');
    if (size === 'large-v3-turbo') size = 'small';
    transcriber = await whisper(false);
  }
  const small = { device: 'wasm' as const, dtype: 'fp32' as const, progress_callback };
  const segmentation = 'onnx-community/pyannote-segmentation-3.0';
  segmentProcessor = await AutoProcessor.from_pretrained(segmentation, { progress_callback });
  segmenter = (await AutoModelForAudioFrameClassification.from_pretrained(segmentation, small)) as unknown as Callable;
  if (payload.speakers) {
    const voiceprint = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
    embeddingProcessor = (await AutoProcessor.from_pretrained(voiceprint, { progress_callback })) as unknown as Callable;
    embedder = (await AutoModel.from_pretrained(voiceprint, small)) as unknown as Callable;
  }
  return { notes };
}

/** Speaker turns found in the audio, in seconds from its start. */
async function segment(audio: Float32Array): Promise<Turn[]> {
  const turns: Turn[] = [];
  for (let position = 0; position < audio.length; position += SEGMENT) {
    const chunk = audio.subarray(position, position + SEGMENT);
    if (chunk.length < RATE / 2) break;
    const { logits } = await segmenter(await segmentProcessor(chunk));
    const [segments] = segmentProcessor.post_process_speaker_diarization(logits, chunk.length);
    for (const { id, start, end } of segments as Array<{ id: number; start: number; end: number }>) {
      if (id === 0 || end - start < 0.1) continue;
      // Classes 4-6 are two people talking at once; attribute them to the first of the pair.
      const local = id <= 3 ? id : id === 6 ? 2 : 1;
      turns.push({ start: position / RATE + start, end: position / RATE + end, local: `${position}:${local}` });
    }
  }
  return turns;
}

async function identify(audio: Float32Array, turns: Turn[], report: (ratio: number) => void): Promise<void> {
  if (!embedder || !embeddingProcessor) return;
  for (const [i, turn] of turns.entries()) {
    if (turn.end - turn.start < 1) continue;
    report(i / turns.length);
    const slice = audio.slice(Math.floor(turn.start * RATE), Math.floor(Math.min(turn.end, turn.start + 10) * RATE));
    const output = await embedder(await embeddingProcessor(slice));
    turn.voice = voices.assign(Array.from(Object.values<any>(output)[0].data as Float32Array), turn.end - turn.start);
  }
  Voices.fillShortTurns(turns);
}

async function block(payload: { samples: Float32Array; final: boolean }, progress: Progress): Promise<void> {
  const audio = new Float32Array(carry.length + payload.samples.length);
  audio.set(carry);
  audio.set(payload.samples, carry.length);
  const offset = carryOffset;
  const duration = audio.length / RATE;

  let turns = await segment(audio);
  let regions = speechRegions(turns);

  // Do not cut a sentence at the end of a block: carry it over to the next one.
  let cut = duration;
  const last = regions[regions.length - 1];
  if (!payload.final && last && last.end > duration - 0.5 && last.start > 0 && duration - last.start < 60) {
    cut = last.start;
    regions = regions.slice(0, -1);
    turns = turns.filter((t) => t.start < cut);
  }
  carry = audio.slice(Math.floor(cut * RATE));
  carryOffset = offset + Math.floor(cut * RATE) / RATE;

  // Telling voices apart is roughly the first third of the work on a block.
  const share = embedder ? 0.3 : 0;
  await identify(audio, turns, (ratio) => progress('window', ratio * share));

  const windows = packWindows(regions);
  for (const [i, [from, to]] of windows.entries()) {
    progress('window', share + (1 - share) * (i / windows.length));
    const start = Math.max(0, from - 0.2);
    const end = Math.min(duration, to + 0.2);
    const output = (await transcriber(audio.subarray(Math.floor(start * RATE), Math.floor(end * RATE)), {
      language: 'portuguese',
      task: 'transcribe',
      return_timestamps: true,
    })) as { text: string; chunks?: Array<{ timestamp: [number, number | null]; text: string }> };
    for (const chunk of output.chunks ?? [{ timestamp: [0, null], text: output.text }]) {
      const text = chunk.text.trim();
      // Whisper is known to invent subtitle credits on noise.
      if (!text || /amara\.org|legendas (?:pela|por|de) /i.test(text)) continue;
      const begin = start + chunk.timestamp[0];
      const stop = Math.min(end, chunk.timestamp[1] === null ? end : start + chunk.timestamp[1]);
      utterances.push({ start: offset + begin, end: offset + stop, text, voice: Voices.speakerOf(turns, begin, stop) });
    }
  }
}

async function finish(): Promise<string> {
  const text = clusterText(utterances, voices, !!embedder);
  utterances = [];
  voices = new Voices();
  carry = new Float32Array(0);
  carryOffset = 0;
  if (!text) throw new UserError('Não foi detetada fala nesta gravação.');
  return text;
}

serve({ load, block, finish }, 'Não foi possível transcrever a gravação.');
