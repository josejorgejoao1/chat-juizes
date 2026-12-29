/** What gets hidden and what stays visible. Pure functions, shared by the worker and the tests. */
import type { DetectedEntity, EntityType } from '@doccloak/core';

export interface FilterOptions {
  anonDates: boolean;
  anonSensitive: boolean;
}

const MONTHS = 'janeiro|fevereiro|março|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro';
const NUMBER = String.raw`(?:\d{1,3}(?:[ .\u00a0]\d{3})+|\d+)(?:,\d+)?`;

const PROPER = String.raw`\p{Lu}[\p{L}'’-]*`;
const JOINER = String.raw`(?:(?:d[aoe]s?|de)\s+)*`;
const STREET = String.raw`(?:[Rr]ua|RUA|R\.|[Aa]venida|AVENIDA|Av\.|[Pp]raça|Pç\.|[Tt]ravessa|Tv\.|[Ll]argo|Lg\.|[Aa]lameda|Al\.|[Ee]strada|Est\.)`;
const RULES_BEFORE = String.raw`(?<![\p{L}\p{N}-])`;
const HONORIFIC = String.raw`(?:Sr|Sra|Dr|Dra|Eng|Prof|D)\.?ª?\.?`;
const ROLE = String.raw`(?:Juiz|Juíza|Presidente|Procurador|Procuradora|Ministro|Ministra|Conselheiro|Conselheira|Desembargador|Desembargadora|Advogado|Advogada|Professor|Professora|Magistrado|Magistrada|Doutor|Doutora|Diretor|Diretora|Dr|Dra|Eng)`;

const RULES: Array<[EntityType, RegExp]> = [
  // A capitalised name right after a title, e.g. "Sr. Carvalho": models often miss a lone surname.
  [
    'PERSON',
    new RegExp(
      String.raw`(?<=(?<![\p{L}\p{N}])${HONORIFIC}[^\S\n])(?!${ROLE}(?![\p{L}]))${PROPER}(?:[^\S\n]+${JOINER}${PROPER})*`,
      'gu',
    ),
  ],
  // Streets and postcodes. DocCloak's patterns for these have no word boundaries.
  [
    'ADDRESS',
    new RegExp(
      String.raw`${RULES_BEFORE}${STREET}(?:\s+${JOINER}(?:\d+\s+de\s+)?${PROPER})+(?:,?\s*(?:n\.?\s*º?\s*)?\d+)?`,
      'gu',
    ),
  ],
  ['ADDRESS', new RegExp(String.raw`${RULES_BEFORE}\d{4}-\d{3}(?:[^\S\n]+${JOINER}${PROPER})*`, 'gu')],
  // Taxpayer numbers have nine digits, like phone numbers: the words before them tell them apart.
  ['SSN', /(?<=\b(?:NIF|NIPC|contribuinte(?:\s+fiscal)?)\s*(?:n\.?\s*[ºo°]\.?\s*)?:?\s*)\d{9}\b/gi],
  // Portuguese case numbers, e.g. 1234/21.5T8LSB or "Processo n.º 123/2020"
  ['OTHER', /\b\d{1,7}\/\d{2}\.\d[A-Z][A-Z0-9]{3,8}(?:[-.][A-Z0-9]{1,3})?\b/g],
  ['OTHER', /(?<=\b(?:[Pp]rocesso|[Pp]roc\.)\s*(?:n\.?\s*[ºo°]\.?\s*)?)\d{1,7}\/\d{2,4}\b(?!\.\d)/g],
  // Citizen card, social security number, licence plates
  ['SSN', /\b\d{8}\s?\d\s?[A-Z]{2}\d\b/g],
  ['SSN', /(?<=\bNISS\s*:?\s*(?:n\.?\s*[ºo°]\.?\s*)?)\d{11}\b/g],
  ['OTHER', /\b(?:[A-Z]{2}-\d{2}-\d{2}|\d{2}-\d{2}-[A-Z]{2}|\d{2}-[A-Z]{2}-\d{2}|[A-Z]{2}-\d{2}-[A-Z]{2})\b/g],
  // Only used when the user asks to hide dates and amounts
  ['DATE', new RegExp(String.raw`\b\d{1,2}(?:\.?º)?\s+de\s+(?:${MONTHS})(?:\s+de\s+\d{4})?`, 'giu')],
  ['CURRENCY', new RegExp(String.raw`€\s?${NUMBER}|\b${NUMBER}\s?(?:€|euros?\b|EUR\b)`, 'giu')],
];

const COMPANY_NAME = new RegExp(String.raw`(?:${PROPER}[^\S\n]+(?:(?:d[aoe]s?|de|e|&)\s+)*)+(?:Lda\.?|S\.A\.?|SGPS)$`, 'u');
const REPLACED = new Set(['regex:pt:street', 'regex:pt:postal', 'regex:universal:postal_city']);

/**
 * Corrects DocCloak's own patterns: its company rule runs back into the sentence before the
 * name, and matches may start in the middle of a word. The replaced rules are dropped.
 */
export function tidyRules(text: string, entities: DetectedEntity[]): DetectedEntity[] {
  return entities.flatMap((e) => {
    const midWord = /\p{L}/u.test(text.charAt(e.start)) && /[\p{L}\p{N}]/u.test(text.charAt(e.start - 1));
    if (REPLACED.has(e.detector) || midWord) return [];
    if (e.detector !== 'regex:pt:company') return [e];
    const match = COMPANY_NAME.exec(e.value);
    if (!match) return [];
    const value = match[0].replace(/^(?:A|O|Da|Do|Na|No)\s+/, '');
    const start = e.start + match.index + match[0].length - value.length;
    return [{ ...e, value, start, end: start + value.length }];
  });
}

export function portugueseRules(text: string): DetectedEntity[] {
  return RULES.flatMap(([type, pattern]) =>
    Array.from(text.matchAll(pattern), (m) => ({
      type,
      value: m[0],
      start: m.index,
      end: m.index + m[0].length,
      confidence: 0.99,
      detector: 'regex:app',
    })),
  );
}

const DATE_VALUE = new RegExp(
  String.raw`^(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}(?:\.?º)?\s+de\s+(?:${MONTHS})(?:\s+de\s+\d{4})?|(?:de\s+)?(?:${MONTHS})(?:\s+de\s+\d{4})?|(?:19|20)\d{2}|\d{1,2}:\d{2}(?::\d{2})?|\d{1,2}h\d{0,2})$`,
  'iu',
);
const AMOUNT_VALUE = new RegExp(
  String.raw`^(?:(?:€|EUR)\s?${NUMBER}|${NUMBER}\s?(?:mil\s|milhões\s(?:de\s)?)?(?:€|euros?|EUR))$`,
  'iu',
);

const PUBLIC_BODY =
  /^(?:(?:o|a|os|as|do|da|no|na)\s+)?(?:tribunal|tribunais|juízo|supremo|relação de|ministério|procuradoria|conservatória|segurança social|instituto d[aoe]|autoridade|polícia|psp\b|gnr\b|finanças|serviço de|direção|direcção|inspeção|provedor|ordem dos|câmara municipal|junta de freguesia|estado português|república|união europeia|comissão|parlamento|assembleia da|governo|banco de portugal|tjue\b|tedh\b|stj\b|sta\b|trl\b|trp\b|trc\b|tre\b|trg\b|csm\b|cej\b)/iu;
const LEGISLATION =
  /^(?:(?:o|a|os|as|do|da|no|na|pelo|pela)\s+)?(?:artigos?|arts?\.|leis?|decreto(?:-lei)?|d\.?l\.|código|cód\.|constituição|regulamento|diretiva|directiva|portaria|acórdão|alínea|convenção|estatuto|cpc|cpp|crp|n\.º|§)(?=[\s.,\d]|$)/iu;
const NOT_A_NAME =
  /^(?:autora?|réus?|rés?|arguid[oa]s?|ofendid[oa]|testemunha|requerente|requerid[oa]|recorrente|recorrid[oa]|juiz|juíza|meritíssim[oa]|procurador[a]?|advogad[oa]|mandatári[oa]|perit[oa]|assistente|demandante|demandad[oa]|exequente|executad[oa]|orador(?:\s*\d+)?|sr\.?|sra\.?|dra?\.?|exm[oa]\.?|sim|não|portugal|espanha|frança|brasil|angola|moçambique|alemanha|reino unido|itália|europa|estados unidos)$/iu;
const TITLES = /^(?:(?:Exm[oa]|Sr|Sra|Dr|Dra|Eng|Engª|Prof|Profª|Dona|D\.|Juiz|Juíza|Arguid[oa]|Autora?|Réu|Ré|Testemunha)\.?[ºª]?\s+)+/u;

const SENSITIVE_LABELS = new Set([
  'HEALTH_DATA',
  'CRIMINAL_OFFENCE_DATA',
  'ETHNIC_ORIGIN',
  'POLITICAL_OPINION',
  'RELIGION_OR_BELIEF',
  'SEXUAL_ORIENTATION',
  'TRADE_UNION_MEMBERSHIP',
  'BIOMETRIC_DATA',
  'PERSON_ATTRIBUTE',
]);

/** Portuguese surnames that are also ordinary words when written in lowercase. */
const COMMON_WORDS = new Set(
  'costa santos reis pinto lobo coelho carneiro leitão neves ramos campos cruz luz branco preto mota faria brito moura matos serra rocha pena guerra vale monte lima prata rosa leal marques ferreira pereira oliveira figueira salgado machado cardoso franco barata galo frade bispo sequeira moreira carvalho nogueira pinheiro'.split(
    ' ',
  ),
);

export function isCommonWordMatch(e: DetectedEntity): boolean {
  return e.detector === 'propagated' && COMMON_WORDS.has(e.value) && e.value === e.value.toLowerCase();
}

function excluded(e: DetectedEntity, options: FilterOptions): boolean {
  const value = e.value.trim();
  const label = e.detector.split(':')[1] ?? '';
  if (!options.anonDates) {
    if (e.type === 'DATE' || e.type === 'CURRENCY') return true;
    if (label === 'FINANCIAL_AMOUNT' || label === 'DATE_OF_BIRTH') return true;
    if (DATE_VALUE.test(value) || AMOUNT_VALUE.test(value)) return true;
  }
  if (label === 'PERSON_ROLE_OR_TITLE') return true;
  if (!options.anonSensitive && SENSITIVE_LABELS.has(label)) return true;
  return NOT_A_NAME.test(value) || LEGISLATION.test(value) || PUBLIC_BODY.test(value) || isCommonWordMatch(e);
}

/** Keeps titles such as "Dr." visible and outside the placeholder. */
function withoutTitle(e: DetectedEntity): DetectedEntity {
  if (e.type !== 'PERSON') return e;
  const title = TITLES.exec(e.value)?.[0].length ?? 0;
  return title && title < e.value.length ? { ...e, value: e.value.slice(title), start: e.start + title } : e;
}

export function filterDetected(entities: DetectedEntity[], options: FilterOptions): DetectedEntity[] {
  const kept: DetectedEntity[] = [];
  const dropped = new Set<string>();
  const prepared = entities.map(withoutTitle);
  for (const e of prepared.filter((e) => e.detector !== 'propagated')) {
    if (excluded(e, options)) dropped.add(e.value.toLowerCase());
    else kept.push(e);
  }
  // Repetitions of a value that was excluded by its category must be excluded too.
  const found = kept.map((e) => e.value.toLowerCase());
  for (const e of prepared.filter((e) => e.detector === 'propagated')) {
    const value = e.value.toLowerCase();
    if (excluded(e, options)) continue;
    if (dropped.has(value) && !found.some((v) => v.includes(value))) continue;
    kept.push(e);
  }
  return kept;
}
