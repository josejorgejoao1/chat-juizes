/** Settings, model picker, usage, review and file preview windows. */
import type { DetectedEntity } from '@doccloak/core';
import { fileBlock, loadSession, maskAll, normalise, splitFileName, type MaskRules } from './anonymize';
import { userMessage } from './errors';
import { checkKey, legalIndex, type Model } from './openrouter';
import { DEFAULT_PERSONALITY } from './settings';
import { loadUsage, usageByDay, wipeAll } from './store';
import type { Attachment, Settings } from './types';

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export const money = (value: number) =>
  `US$ ${value.toLocaleString('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 4 : 2 })}`;

export function setupDialogs(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('dialog [data-close]')) {
    button.onclick = () => button.closest('dialog')!.close();
  }
}

/** Resolves with the value of the button that closed the dialog ('' for Esc). */
function ask(dialog: HTMLDialogElement): Promise<string> {
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
}

const CHECKBOXES = {
  's-review': 'review',
  's-dates': 'anonDates',
  's-sensitive': 'anonSensitive',
  's-zdr': 'zdr',
  's-ocr': 'ocr',
  's-speakers': 'speakers',
  's-webgpu': 'webgpu',
} as const;

/** Resolves with the new settings, or null when cancelled. */
export async function settingsDialog(settings: Settings, hint?: string): Promise<Settings | null> {
  const key = $<HTMLInputElement>('s-key');
  const personality = $<HTMLTextAreaElement>('s-personality');
  const anon = $<HTMLSelectElement>('s-anon');
  const stt = $<HTMLSelectElement>('s-stt');
  const status = $('s-key-status');
  const initialStatus = [...status.childNodes];

  key.value = settings.apiKey;
  personality.value = settings.personality;
  anon.value = settings.anonModel;
  stt.value = settings.sttModel;
  for (const [id, name] of Object.entries(CHECKBOXES)) $<HTMLInputElement>(id).checked = settings[name];
  if (hint) status.textContent = hint;

  $('s-reset').onclick = () => (personality.value = DEFAULT_PERSONALITY);
  $('s-test').onclick = async () => {
    status.textContent = 'A testar…';
    try {
      const { remaining } = await checkKey(key.value.trim());
      status.textContent = `A chave é válida.${remaining === null ? '' : ` Limite disponível: ${money(remaining)}.`}`;
    } catch (error) {
      status.textContent = userMessage(error, 'Não foi possível testar a chave.');
    }
  };
  $('s-wipe').onclick = async () => {
    if (!confirm('Apagar a chave, as definições, as conversas, o registo de utilização e os modelos descarregados?')) return;
    await wipeAll();
    location.reload();
  };

  const answer = await ask($<HTMLDialogElement>('settings'));
  status.replaceChildren(...initialStatus);
  if (answer !== 'save') return null;
  const next: Settings = {
    ...settings,
    apiKey: key.value.trim(),
    personality: personality.value.trim(),
    anonModel: anon.value as Settings['anonModel'],
    sttModel: stt.value as Settings['sttModel'],
  };
  for (const [id, name] of Object.entries(CHECKBOXES)) next[name] = $<HTMLInputElement>(id).checked;
  return next;
}

const perMillion = (price?: string) =>
  price === undefined || Number(price) < 0 ? '?' : (Number(price) * 1e6).toLocaleString('pt-PT', { maximumFractionDigits: 2 });

export function modelDialog(models: Model[], settings: Settings, choose: (model: Model) => void): void {
  const dialog = $<HTMLDialogElement>('models');
  const search = $<HTMLInputElement>('model-search');
  const list = $('model-list');
  const render = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = models.filter((m) => words.every((w) => `${m.name} ${m.id}`.toLowerCase().includes(w)));
    list.replaceChildren(
      ...shown.map((m) => {
        const index = legalIndex(m);
        const button = el('button', {
          type: 'button',
          onclick: () => {
            choose(m);
            dialog.close();
          },
        });
        if (m.id === settings.model) button.setAttribute('aria-current', 'true');
        button.append(
          el('strong', {}, m.name),
          el(
            'small',
            {},
            `${index === null ? 'Sem índice jurídico' : `Índice jurídico: ${index}`} · entrada ${perMillion(m.pricing?.prompt)} · saída ${perMillion(m.pricing?.completion)}`,
          ),
        );
        return el('li', {}, button);
      }),
    );
    if (!shown.length) list.append(el('li', { className: 'help' }, 'Nenhum modelo encontrado.'));
  };
  search.value = '';
  search.oninput = render;
  render();
  dialog.showModal();
  search.focus();
}

export function usageDialog(): void {
  const days = usageByDay(loadUsage());
  const content = $('usage-content');
  if (!days.length) {
    content.replaceChildren(el('p', {}, 'Ainda não há pedidos registados.'));
  } else {
    const row = (tag: 'td' | 'th', ...cells: string[]) => el('tr', {}, ...cells.map((c) => el(tag, {}, c)));
    const month = days[0].day.slice(0, 7);
    const sum = (list: typeof days) => list.reduce((total, d) => total + d.cost, 0);
    content.replaceChildren(
      el('p', {}, `Total deste mês (${month}): ${money(sum(days.filter((d) => d.day.startsWith(month))))} · Total: ${money(sum(days))}`),
      el(
        'table',
        { className: 'usage' },
        row('th', 'Dia', 'Pedidos', 'Tokens', 'Custo'),
        ...days.map((d) =>
          row(
            'td',
            d.day.split('-').reverse().join('/'),
            String(d.requests),
            d.tokens.toLocaleString('pt-PT'),
            `${money(d.cost)}${d.unknown ? ` (+${d.unknown} sem custo comunicado)` : ''}`,
          ),
        ),
      ),
      el('p', { className: 'help' }, 'Registo deste navegador. O valor faturado está em openrouter.ai/activity.'),
    );
  }
  $<HTMLDialogElement>('usage').showModal();
}

export function previewDialog(file: Attachment): void {
  $('preview-title').textContent = file.name;
  $('preview-notes').textContent = [
    file.speech ? 'Transcrição automática: confirme as passagens importantes.' : '',
    file.ocr ? 'Contém texto obtido por OCR.' : '',
    ...file.notes,
  ]
    .filter(Boolean)
    .join(' ');
  $('preview-text').textContent = file.text;
  $<HTMLDialogElement>('preview').showModal();
}

export interface Outgoing {
  personality: string;
  text: string;
  files: Attachment[];
}

/** The texts to anonymise, in a fixed order: personality, message, then name and content of each file. */
export const outgoingTexts = ({ personality, text, files }: Outgoing) => [
  personality,
  text,
  ...files.flatMap((f) => [splitFileName(f.name).stem, f.text]),
];

/** Puts the anonymised texts back together as the content to send. */
export function compose(files: Attachment[], masked: string[]): { personality: string; content: string } {
  const [personality, text, ...rest] = masked;
  const blocks = files.map((f, i) => fileBlock(`${rest[2 * i]}${splitFileName(f.name).extension}`, f, rest[2 * i + 1]));
  return { personality, content: [...blocks, text].filter(Boolean).join('\n\n') };
}

/** Lets the user check what leaves the computer. Resolves with the updated rules, or null when cancelled. */
export async function reviewDialog(
  outgoing: Outgoing,
  detected: DetectedEntity[][],
  serialised: string,
  rules: MaskRules,
  notes: string[],
  contextLength?: number,
): Promise<MaskRules | null> {
  const texts = outgoingTexts(outgoing);
  const keep = [...rules.keep];
  const manual = [...rules.manual];
  const list = $('review-values');
  const term = $<HTMLInputElement>('review-term');

  const render = () => {
    // Everything that could be hidden, whether or not the user has chosen to leave it visible.
    const all = loadSession(serialised);
    const allMasked = maskAll(all, texts, detected, { keep: [], manual }).join('\n');
    const candidates = all.getEntries().filter((e) => allMasked.includes(e.replacement));

    const session = loadSession(serialised);
    const { personality, content } = compose(outgoing.files, maskAll(session, texts, detected, { keep, manual }));
    const kept = new Set(keep.map(normalise));
    list.replaceChildren(
      ...candidates.map((entry) => {
        const box = el('input', { type: 'checkbox', checked: !kept.has(normalise(entry.original)) });
        box.onchange = () => {
          const at = keep.findIndex((k) => normalise(k) === normalise(entry.original));
          if (box.checked && at >= 0) keep.splice(at, 1);
          if (!box.checked && at < 0) keep.push(entry.original);
          render();
        };
        const token = session.getForward(entry.original);
        return el('li', {}, el('label', {}, box, ` ${entry.original}`, token && box.checked ? ` → ${token}` : ''));
      }),
    );
    if (!candidates.length) list.append(el('li', { className: 'help' }, 'Não foram encontrados dados pessoais.'));
    $('review-text').textContent = [content, personality && `— Personalidade —\n${personality}`].filter(Boolean).join('\n\n');
    const tokens = Math.round((content.length + personality.length) / 3.5);
    $('review-notes').textContent = [
      `Tamanho aproximado: ${tokens.toLocaleString('pt-PT')} tokens (mais o histórico da conversa).`,
      contextLength && tokens > contextLength * 0.9 ? 'Atenção: pode exceder o limite deste modelo.' : '',
      ...notes,
    ]
      .filter(Boolean)
      .join(' ');
  };

  const add = () => {
    const value = term.value.trim();
    if (value.length < 2) return;
    manual.push(value);
    const at = keep.findIndex((k) => normalise(k) === normalise(value));
    if (at >= 0) keep.splice(at, 1);
    term.value = '';
    render();
  };
  $('review-add').onclick = add;
  term.onkeydown = (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    add();
  };
  term.value = '';
  render();
  return (await ask($<HTMLDialogElement>('review'))) === 'send' ? { keep, manual } : null;
}
