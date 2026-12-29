import { FFmpeg, FFFSType } from '@ffmpeg/ffmpeg';
import { UserError } from './errors';

export const RATE = 16000;
export const BLOCK_SECONDS = 600;

/**
 * Decodes any audio or video format to 16 kHz mono, one 10-minute block at a time.
 * The file is read from disk as needed instead of being loaded whole.
 */
export async function decodeAudio(
  ffmpeg: FFmpeg,
  base: string,
  file: File,
  onBlock: (samples: Float32Array, offset: number, duration?: number) => Promise<void>,
): Promise<void> {
  await ffmpeg.load({
    coreURL: `${base}vendor/ffmpeg/ffmpeg-core.js`,
    wasmURL: `${base}vendor/ffmpeg/ffmpeg-core.wasm`,
  });
  let duration: number | undefined;
  ffmpeg.on('log', ({ message }) => {
    const match = /Duration: (\d+):(\d+):(\d+(?:\.\d+)?)/.exec(message);
    if (match) duration = Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  });
  const name = `gravacao${/\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? ''}`;
  await ffmpeg.createDir('/entrada');
  await ffmpeg.mount(FFFSType.WORKERFS, { files: [new File([file], name)] }, '/entrada');

  for (let start = 0; ; start += BLOCK_SECONDS) {
    const status = await ffmpeg.exec([
      ...['-ss', String(start), '-t', String(BLOCK_SECONDS), '-i', `/entrada/${name}`],
      ...['-map', '0:a:0', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-y', 'bloco.raw'],
    ]);
    if (status !== 0) {
      if (start === 0) throw new UserError('Não foi possível ler o áudio deste ficheiro. O formato pode não ser suportado.');
      break;
    }
    const data = (await ffmpeg.readFile('bloco.raw')) as Uint8Array;
    await ffmpeg.deleteFile('bloco.raw');
    const count = Math.floor(data.byteLength / 4);
    if (!count) break;
    const samples = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + count * 4));
    const full = count >= (BLOCK_SECONDS - 1) * RATE;
    await onBlock(samples, start, duration);
    if (!full) break;
  }
}
