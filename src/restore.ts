import type { AnonymizationSession } from '@doccloak/core';

/** Models sometimes escape placeholders as markdown ([PERSON\_1]); undo that before restoring. */
function unescapePlaceholders(text: string): string {
  return text.replace(/\\?\[((?:[A-Z0-9]|\\?_)+)\\?\]/g, (_, inner: string) => `[${inner.replace(/\\_/g, '_')}]`);
}

export function restore(session: AnonymizationSession, raw: string): string {
  return session.deanonymize(unescapePlaceholders(raw));
}

/**
 * The part of a streaming reply that is safe to show: without the word still being written
 * and without an unclosed "[", so a placeholder is never shown half-way.
 */
export function stablePrefix(raw: string): string {
  const lastBreak = /\s\S*$/.exec(raw);
  let text = lastBreak ? raw.slice(0, lastBreak.index + 1) : '';
  const open = text.lastIndexOf('[');
  if (open > text.lastIndexOf(']') && text.length - open < 80) text = text.slice(0, open);
  return text;
}
