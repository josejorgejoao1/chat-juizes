/** Pure logic of the transcription: grouping speech, telling speakers apart and laying out the text. */

export interface Turn {
  start: number;
  end: number;
  /** Speaker within one 10-second model window. */
  local: string;
  voice?: number;
}

export interface Utterance {
  start: number;
  end: number;
  text: string;
  voice?: number;
}

const SAME_VOICE = 0.45;
const MAX_VOICES = 20;

const dot = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0);
function unit(v: number[]): number[] {
  const length = Math.sqrt(dot(v, v)) || 1;
  return v.map((x) => x / length);
}

/** Incremental clustering of voice embeddings (cosine similarity). */
export class Voices {
  private clusters: Array<{ sum: number[]; seconds: number }> = [];
  /** Clusters merged at the end: index -> surviving index. */
  private merged = new Map<number, number>();

  assign(embedding: number[], seconds: number): number {
    const vector = unit(embedding);
    let best = -1;
    let score = -1;
    this.clusters.forEach((c, i) => {
      const s = dot(unit(c.sum), vector);
      if (s > score) [best, score] = [i, s];
    });
    if (best < 0 || (score < SAME_VOICE && this.clusters.length < MAX_VOICES)) {
      this.clusters.push({ sum: vector.map((v) => v * seconds), seconds });
      return this.clusters.length - 1;
    }
    const cluster = this.clusters[best];
    cluster.sum = cluster.sum.map((v, i) => v + vector[i] * seconds);
    cluster.seconds += seconds;
    return best;
  }

  /** Merges clusters that turned out alike, and stray fragments, into their closest voice. */
  consolidate(): void {
    const alive = new Set(this.clusters.keys());
    for (;;) {
      let pair: [number, number] | undefined;
      let score = -Infinity;
      for (const a of alive) {
        for (const b of alive) {
          if (a === b || this.clusters[a].seconds > this.clusters[b].seconds) continue;
          const s = dot(unit(this.clusters[a].sum), unit(this.clusters[b].sum));
          const stray = this.clusters[a].seconds < 4;
          if ((s >= SAME_VOICE || stray) && s > score) [pair, score] = [[a, b], s];
        }
      }
      if (!pair) return;
      const [from, to] = pair;
      this.clusters[to].sum = this.clusters[to].sum.map((v, i) => v + this.clusters[from].sum[i]);
      this.clusters[to].seconds += this.clusters[from].seconds;
      this.merged.set(from, to);
      alive.delete(from);
    }
  }

  resolve(voice: number): number {
    let v = voice;
    while (this.merged.has(v)) v = this.merged.get(v)!;
    return v;
  }

  /** Turns too short for a reliable voiceprint take the voice of their window or nearest neighbour. */
  static fillShortTurns(turns: Turn[]): void {
    const known = turns.filter((t) => t.voice !== undefined);
    for (const turn of turns) {
      if (turn.voice !== undefined) continue;
      const distance = (t: Turn) => Math.max(t.start - turn.end, turn.start - t.end, 0);
      const same = known.find((t) => t.local === turn.local);
      const nearest = [...known].sort((a, b) => distance(a) - distance(b))[0];
      turn.voice = (same ?? nearest)?.voice;
    }
  }

  static speakerOf(turns: Turn[], start: number, end: number): number | undefined {
    const overlap = new Map<number, number>();
    for (const t of turns) {
      if (t.voice === undefined) continue;
      const shared = Math.min(end, t.end) - Math.max(start, t.start);
      if (shared > 0) overlap.set(t.voice, (overlap.get(t.voice) ?? 0) + shared);
    }
    return [...overlap].sort((a, b) => b[1] - a[1])[0]?.[0];
  }
}

export function speechRegions(turns: Turn[]): Array<{ start: number; end: number }> {
  const regions: Array<{ start: number; end: number }> = [];
  for (const { start, end } of [...turns].sort((a, b) => a.start - b.start)) {
    const last = regions[regions.length - 1];
    if (last && start - last.end < 0.5) last.end = Math.max(last.end, end);
    else regions.push({ start, end });
  }
  return regions.filter((r) => r.end - r.start >= 0.3);
}

/** Groups speech into windows of at most 29 s, the most Whisper can read at once. */
export function packWindows(regions: Array<{ start: number; end: number }>, limit = 29): Array<[number, number]> {
  const windows: Array<[number, number]> = [];
  for (const { start, end } of regions) {
    let from = start;
    for (; end - from > limit; from += limit) windows.push([from, from + limit]);
    const last = windows[windows.length - 1];
    if (last && end - last[0] <= limit) last[1] = end;
    else windows.push([from, end]);
  }
  return windows;
}

export function timestamp(seconds: number): string {
  const s = Math.floor(seconds);
  const pad = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(s / 3600);
  return `${hours ? `${hours}:` : ''}${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** One paragraph per speaker turn: "[00:12] Orador 1: ..." */
export function clusterText(utterances: Utterance[], voices: Voices, speakers: boolean): string {
  if (speakers) voices.consolidate();
  const numbers = new Map<number, number>();
  const paragraphs: Array<{ start: number; speaker?: number; text: string }> = [];
  let previous: number | undefined;
  for (const u of utterances) {
    let speaker: number | undefined;
    if (speakers) {
      const voice = u.voice === undefined ? undefined : voices.resolve(u.voice);
      if (voice !== undefined && !numbers.has(voice)) numbers.set(voice, numbers.size + 1);
      speaker = voice === undefined ? previous : numbers.get(voice);
      previous = speaker;
    }
    const last = paragraphs[paragraphs.length - 1];
    if (last && last.speaker === speaker && u.start - last.start < 60) last.text += ` ${u.text}`;
    else paragraphs.push({ start: u.start, speaker, text: u.text });
  }
  return paragraphs
    .map((p) => `[${timestamp(p.start)}] ${p.speaker ? `Orador ${p.speaker}: ` : ''}${p.text}`)
    .join('\n');
}
