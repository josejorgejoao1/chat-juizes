import { describe, expect, it, vi } from 'vitest';
import {
  chatBody,
  effortOptions,
  explainError,
  sseParser,
  streamChat,
  textModels,
  type Model,
} from '../src/openrouter';
import { Voices, clusterText, packWindows } from '../src/transcript';

const model = (extra: Partial<Model>): Model => ({ id: 'a/b', name: 'B', architecture: { output_modalities: ['text'] }, ...extra });
const scored = (name: string, legal_index: number) =>
  model({ name, benchmarks: { artificial_analysis: { legal_index } } });

describe('models', () => {
  it('lists only text models that can chat, best legal index first', () => {
    const list = [
      model({ name: 'sem' }),
      scored('baixo', 10),
      scored('alto', 60),
      model({ name: 'img', architecture: { output_modalities: ['image', 'text'] } }),
      model({ name: 'lote', id: 'a/b:batch' }),
    ];
    expect(textModels(list).map((m) => m.name)).toEqual(['alto', 'baixo', 'sem']);
  });

  it('offers the effort levels each model declares', () => {
    expect(effortOptions(model({}))).toBeNull();
    expect(effortOptions(model({ reasoning: {} }))).toBeNull();
    expect(effortOptions(model({ reasoning: { supported_efforts: ['high', 'low'] } }))).toEqual(['low', 'high']);
    expect(effortOptions(model({ reasoning: { supported_efforts: null } }))).toContain('none');
    expect(effortOptions(model({ reasoning: { supported_efforts: null, mandatory: true } }))).not.toContain('none');
  });
});

describe('requests', () => {
  const sse = (...events: object[]) =>
    new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n');
  const send = () => streamChat('k', chatBody('a/b', [], 'high', true), new AbortController().signal, () => {});

  it('always forbids data collection', () => {
    expect(chatBody('a/b', [], undefined, false).provider).toEqual({ data_collection: 'deny' });
    expect(chatBody('a/b', [], 'high', true).provider).toEqual({ data_collection: 'deny', zdr: true });
  });

  it('collects the text and cost of a streamed reply', async () => {
    vi.stubGlobal('fetch', async () =>
      sse({ id: 'g', choices: [{ delta: { content: 'Olá ' } }] }, { choices: [{ delta: { content: 'mundo' }, finish_reason: 'stop' }], usage: { cost: 0.5 } }),
    );
    const result = await send();
    expect(result).toMatchObject({ text: 'Olá mundo', cost: 0.5 });
    expect(result.problem).toBeUndefined();
  });

  it('keeps a partial reply and explains the failure in Portuguese', async () => {
    vi.stubGlobal('fetch', async () =>
      sse({ id: 'g', choices: [{ delta: { content: 'Meio' } }] }, { error: { code: 502, message: 'boom' } }),
    );
    expect(await send()).toMatchObject({ text: 'Meio', problem: expect.stringContaining('indisponível') });
  });

  it('explains when no provider meets the privacy requirements', async () => {
    vi.stubGlobal('fetch', async () =>
      new Response(JSON.stringify({ error: { message: 'No endpoints found matching your data policy' } }), { status: 404 }),
    );
    await expect(send()).rejects.toThrow('requisitos de privacidade');
    expect(explainError(401)).toContain('chave');
  });

  it('reassembles events split across network packets', () => {
    const events: string[] = [];
    const parse = sseParser((d) => events.push(d));
    for (const piece of [': keep-alive\n', 'data: {"a"', ':1}\r\n\r\nda', 'ta: [DONE]\n']) parse(piece);
    expect(events).toEqual(['{"a":1}', '[DONE]']);
  });
});

describe('transcription', () => {
  it('tells voices apart and numbers them by order of appearance', () => {
    const voices = new Voices();
    const a = voices.assign([1, 0, 0], 5);
    const b = voices.assign([0, 1, 0], 5);
    const again = voices.assign([0.9, 0.1, 0], 5);
    const stray = voices.assign([0, 0.2, 1], 1);
    expect(again).toBe(a);
    const text = clusterText(
      [b, a, stray].map((voice, i) => ({ start: i * 10, end: i * 10 + 5, text: `frase ${i}`, voice })),
      voices,
      true,
    );
    expect(text).toBe('[00:00] Orador 1: frase 0\n[00:10] Orador 2: frase 1\n[00:20] Orador 1: frase 2');
  });

  it('never gives the speech model more than 29 seconds at once', () => {
    const windows = packWindows([{ start: 0, end: 70 }, { start: 71, end: 75 }, { start: 100, end: 110 }]);
    expect(windows.every(([from, to]) => to - from <= 29)).toBe(true);
    expect(windows).toEqual([[0, 29], [29, 58], [58, 75], [100, 110]]);
  });
});
