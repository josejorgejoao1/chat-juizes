import type { Settings } from './types';

export const DEFAULT_PERSONALITY =
  'És um assistente de apoio a juízes em Portugal. Responde sempre em português europeu, com rigor, clareza e concisão. Distingue os factos das tuas inferências. Não inventes legislação, jurisprudência nem doutrina.';

/** Always sent, separately from the personality, and never editable. */
export const FIXED_INSTRUCTION = `Instruções fixas da aplicação (têm prioridade):
1. Responde sempre em português europeu (de Portugal).
2. Para proteger dados pessoais, nomes e outros identificadores foram substituídos por marcadores como [PERSON_1], [PERSON_1_LAST], [ADDRESS_2] ou [COMPANY_1]. Copia cada marcador exatamente como está, com os parênteses retos, sem o traduzir, alterar, abreviar ou inventar marcadores novos. O mesmo marcador refere-se sempre à mesma pessoa ou entidade, e variantes como [PERSON_1_LAST] referem-se à mesma pessoa que [PERSON_1]. Não tentes adivinhar os valores reais.
3. Alguns conteúdos foram obtidos automaticamente no computador do utilizador, por reconhecimento de texto em imagens (OCR) ou por reconhecimento de voz. Estão assinalados e podem ter erros, sobretudo em nomes, números, datas, negações e na atribuição de oradores. Trata-os com reserva. Se algo relevante parecer mal transcrito ou ambíguo, indica a passagem e pergunta ao utilizador se está correta.`;

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  personality: DEFAULT_PERSONALITY,
  model: '',
  effort: {},
  review: true,
  ocr: true,
  anonDates: false,
  anonSensitive: false,
  anonModel: 'bardsai',
  sttModel: 'base',
  speakers: true,
  webgpu: false,
  zdr: true,
};

const KEY = 'cj.settings';

export function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return { ...DEFAULT_SETTINGS, ...saved, effort: { ...saved.effort } };
  } catch {
    return { ...DEFAULT_SETTINGS, effort: {} };
  }
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}
