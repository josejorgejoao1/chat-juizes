/** Replaces values with placeholders using the conversation's table. Everything sent to an API goes through here. */
import { AnonymizationSession, propagateEntities, resolveOverlaps, type DetectedEntity, type EntityType } from '@doccloak/core';
import { isCommonWordMatch } from './entities';
import type { Extraction } from './types';

export function loadSession(serialised: string): AnonymizationSession {
  return serialised ? AnonymizationSession.deserialize(serialised) : new AnonymizationSession();
}

const NAME_SHAPE = /^\p{Lu}[\p{L}'’-]+(?:\s+(?:(?:d[aoe]s?|e)\s+)?\p{Lu}[\p{L}'’-]+)*$/u;

const seed = (value: string, type: EntityType): DetectedEntity => ({
  type,
  value,
  start: -1,
  end: -1,
  confidence: 1,
  detector: 'known',
});

export const normalise = (value: string) => value.trim().toLowerCase();

export interface MaskRules {
  keep: string[];
  manual: string[];
}

/**
 * Hides the detected entities, every value already in the table and every term the user asked
 * to hide, including repetitions the detector missed.
 */
export function maskText(
  session: AnonymizationSession,
  text: string,
  detected: DetectedEntity[],
  rules: MaskRules,
): string {
  const keep = new Set(rules.keep.map(normalise));
  // A value left visible stays whole: nothing inside it is hidden either.
  const lower = text.toLowerCase();
  const kept: Array<[number, number]> = [];
  for (const value of keep) {
    for (let at = value ? lower.indexOf(value) : -1; at >= 0; at = lower.indexOf(value, at + 1)) {
      kept.push([at, at + value.length]);
    }
  }
  const visible = (e: DetectedEntity) => !keep.has(normalise(e.value));
  const seeds = [
    ...session.getEntries().map((e) => seed(e.original, e.entityType)),
    ...rules.manual.map((term) => seed(term, NAME_SHAPE.test(term) ? 'PERSON' : 'OTHER')),
    ...detected.map((e) => seed(e.value, e.type)),
  ].filter(visible);
  const placeholders = Array.from(text.matchAll(/\[[A-Z][A-Z0-9_]*\]/g), (m) => [m.index, m.index + m[0].length]);
  const all = [...detected, ...propagateEntities(text, seeds)].filter(
    (e) =>
      visible(e) &&
      !isCommonWordMatch(e) &&
      !kept.some(([from, to]) => e.start >= from && e.end <= to) &&
      !placeholders.some(([from, to]) => e.start < to && e.end > from),
  );
  return session.anonymizeText(text, resolveOverlaps(all));
}

/** Masks several texts so that a value found in any of them is hidden in all of them. */
export function maskAll(
  session: AnonymizationSession,
  texts: string[],
  detected: DetectedEntity[][],
  rules: MaskRules,
): string[] {
  texts.forEach((text, i) => maskText(session, text, detected[i], rules));
  return texts.map((text, i) => maskText(session, text, detected[i], rules));
}

/** Separators are turned into spaces so names inside a file name can be detected. */
export function splitFileName(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf('.');
  const extension = dot > 0 ? name.slice(dot) : '';
  return { stem: name.slice(0, name.length - extension.length).replace(/[_.\-\s]+/g, ' ').trim(), extension };
}

const KIND_LABELS: Record<Extraction['kind'], string> = {
  pdf: 'PDF',
  docx: 'documento Word',
  doc: 'documento Word',
  xlsx: 'folha de cálculo',
  image: 'imagem',
  audio: 'gravação áudio',
  text: 'texto',
};

export function fileBlock(name: string, file: Extraction, text: string): string {
  const warnings = [
    file.speech &&
      'Transcrição automática por reconhecimento de voz: pode conter erros, sobretudo em nomes, números, datas, negações e na identificação dos oradores.',
    file.ocr && 'Contém texto obtido por OCR a partir de imagens: pode conter erros.',
  ].filter(Boolean);
  const attributes = [
    `nome="${name.replace(/"/g, "'")}"`,
    `tipo="${KIND_LABELS[file.kind]}"`,
    ...(warnings.length ? [`aviso="${warnings.join(' ')}"`] : []),
  ].join(' ');
  const left = file.notes.length ? `\n[Partes não lidas: ${file.notes.join(' ')}]` : '';
  return `<ficheiro ${attributes}>\n${text}${left}\n</ficheiro>`;
}
