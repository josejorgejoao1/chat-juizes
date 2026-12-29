import { describe, expect, it } from 'vitest';
import { detectWithRegex, type DetectedEntity, type EntityType } from '@doccloak/core';
import JSZip from 'jszip';
import { loadSession, maskAll, maskText } from '../src/anonymize';
import { markdownToDocx } from '../src/docx-export';
import { filterDetected, portugueseRules, tidyRules } from '../src/entities';
import { restore, stablePrefix } from '../src/restore';

const entity = (text: string, value: string, type: EntityType, detector: string): DetectedEntity => ({
  type,
  value,
  start: text.indexOf(value),
  end: text.indexOf(value) + value.length,
  confidence: 0.9,
  detector,
});
const none = { keep: [], manual: [] };
const hide = (text: string, values: Array<[string, EntityType, string]>, options = { anonDates: false, anonSensitive: false }) =>
  filterDetected(
    values.map(([value, type, detector]) => entity(text, value, type, detector)),
    options,
  ).map((e) => e.value);

describe('what gets hidden', () => {
  const text =
    'Em 12 de março de 2024 o Dr. Rui Lima pagou € 500 ao Tribunal da Relação do Porto, artigo 483.º, com diabetes.';
  const found: Array<[string, EntityType, string]> = [
    ['12 de março de 2024', 'OTHER', 'bardsai:DOCUMENT_REFERENCE'],
    ['Dr. Rui Lima', 'PERSON', 'bardsai:PERSON_NAME'],
    ['€ 500', 'OTHER', 'bardsai:FINANCIAL_AMOUNT'],
    ['Tribunal da Relação do Porto', 'COMPANY', 'bardsai:ORGANIZATION_NAME'],
    ['artigo 483.º', 'OTHER', 'bardsai:DOCUMENT_REFERENCE'],
    ['diabetes', 'OTHER', 'bardsai:HEALTH_DATA'],
  ];

  it('keeps dates, amounts, courts, legislation, titles and sensitive categories by default', () => {
    expect(hide(text, found)).toEqual(['Rui Lima']);
  });

  it('hides dates, amounts and sensitive categories when asked', () => {
    expect(hide(text, found, { anonDates: true, anonSensitive: true })).toEqual([
      '12 de março de 2024',
      'Rui Lima',
      '€ 500',
      'diabetes',
    ]);
  });

  it('does not mistake ordinary prose for addresses or company names', () => {
    const run = (text: string) =>
      [...tidyRules(text, detectWithRegex(text, 'pt')), ...portugueseRules(text)]
        .filter((e) => e.type === 'ADDRESS' || e.type === 'COMPANY')
        .map((e) => e.value);
    // DocCloak alone reads "Al. Responde…", "al. O juiz" and "2024 João" as addresses.
    expect(run('És um assistente em Portugal. Responde sempre em português europeu.')).toEqual([]);
    expect(run('Compareceu no tribunal. O juiz ouviu. Por favor. Depois saiu.')).toEqual([]);
    expect(run('Em março de 2024 João saiu.')).toEqual([]);
    expect(run('Vive na Rua 25 de Abril, n.º 3 com a família')).toEqual(['Rua 25 de Abril, n.º 3']);
    expect(run('em 1200-195 Lisboa intentou a ação')).toEqual(['1200-195 Lisboa']);
    expect(run('intentou ação contra a sociedade Construções Alvorada Lda')).toEqual(['Construções Alvorada Lda']);
  });

  it('hides a lone surname after a title, but not a role', () => {
    const names = (text: string) => portugueseRules(text).filter((e) => e.type === 'PERSON').map((e) => e.value);
    expect(names('O ofendido Sr. Carvalho e a Dr.ª Ana de Sousa.')).toEqual(['Carvalho', 'Ana de Sousa']);
    expect(names('Exmo. Sr. Juiz de Direito, o Sr. Presidente e a ADD. Sim.')).toEqual([]);
  });

  it('finds Portuguese identifiers', () => {
    const values = portugueseRules(
      'Processo n.º 1234/21.5T8LSB, contribuinte n.º 123456789, CC 12345678 9 ZZ4, matrícula AA-12-BC.',
    ).map((e) => `${e.type}:${e.value}`);
    expect(values).toEqual(
      expect.arrayContaining(['SSN:123456789', 'OTHER:1234/21.5T8LSB', 'SSN:12345678 9 ZZ4', 'OTHER:AA-12-BC']),
    );
  });
});

describe('replacement table', () => {
  it('gives a person the same placeholder across messages and restores every variant', () => {
    const session = loadSession('');
    const first = 'João Silva mora em Braga.';
    const one = maskText(session, first, [entity(first, 'João Silva', 'PERSON', 'bardsai:PERSON_NAME')], none);
    const later = loadSession(session.serialize());
    // Not detected this time, but already known.
    const two = maskText(later, 'O Silva e o JOÃO SILVA não compareceram.', [], none);
    expect(one).toBe('[PERSON_1] mora em Braga.');
    expect(two).not.toMatch(/silva/i);
    expect(two.match(/\[PERSON_1[A-Z_0-9]*\]/g)).toHaveLength(2);
    expect(restore(later, two)).toBe('O Silva e o JOÃO SILVA não compareceram.');
  });

  it('hides a value in every text even if it was detected only in the last one', () => {
    const session = loadSession('');
    const texts = ['Quem é Ana Matos?', 'A testemunha Ana Matos declarou.'];
    const masked = maskAll(session, texts, [[], [entity(texts[1], 'Ana Matos', 'PERSON', 'bardsai:PERSON_NAME')]], none);
    expect(masked.join(' ')).not.toContain('Ana Matos');
  });

  it('respects values kept visible and terms added by hand, without touching placeholders', () => {
    const session = loadSession('');
    const text = 'Rita Costa viu o armazém azul na costa. PERSON.';
    const masked = maskText(session, text, [entity(text, 'Rita Costa', 'PERSON', 'bardsai:PERSON_NAME')], {
      keep: [],
      manual: ['armazém azul'],
    });
    expect(masked).toBe('[PERSON_1] viu o [OTHER_1] na costa. PERSON.');
    expect(maskText(session, masked, [], { keep: [], manual: ['PERSON'] })).toContain('[PERSON_1]');
    expect(maskText(session, 'Rita Costa', [], { keep: ['rita costa'], manual: [] })).toBe('Rita Costa');
    const judge = 'João Silva';
    const found = [entity(judge, 'João Silva', 'PERSON', 'bardsai:PERSON_NAME'), entity(judge, 'Silva', 'PERSON', 'propagated')];
    expect(maskText(loadSession(''), judge, found, { keep: ['João Silva'], manual: [] })).toBe(judge);
  });

  it('never shows part of a placeholder while streaming', () => {
    const session = loadSession('');
    const text = 'Rui Lima';
    maskText(session, text, [entity(text, 'Rui Lima', 'PERSON', 'bardsai:PERSON_NAME')], none);
    const reply = 'O senhor [PERSON_1] e [PERSON\\_1] e PERSON_1 compareceram.';
    for (let length = 0; length <= reply.length; length++) {
      const shown = restore(session, stablePrefix(reply.slice(0, length)));
      expect(shown).not.toMatch(/\[|PERS/);
    }
    expect(restore(session, reply)).toBe('O senhor Rui Lima e Rui Lima e Rui Lima compareceram.');
  });
});

describe('Word export', () => {
  it('writes headings, lists and tables as a readable document', async () => {
    const blob = await markdownToDocx('# Título\n\n1. um **dois**\n2. três & "quatro"\n\n| A |\n|---|\n| Rui Lima |\n\u0007');
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    const xml = await zip.file('word/document.xml')!.async('string');
    for (const part of ['Título', 'dois', 'três &amp; &quot;quatro&quot;', 'Rui Lima', '<w:tbl>', '<w:numPr>']) {
      expect(xml).toContain(part);
    }
    expect(xml).not.toContain('\u0007');
  });
});
