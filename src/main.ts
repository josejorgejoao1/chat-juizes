import './style.css';
import type { DetectedEntity } from '@doccloak/core';
import { loadSession, maskAll, maskText, type MaskRules } from './anonymize';
import {
  $,
  compose,
  el,
  modelDialog,
  money,
  outgoingTexts,
  previewDialog,
  reviewDialog,
  settingsDialog,
  setupDialogs,
  usageDialog,
  type Outgoing,
} from './dialogs';
import { markdownToDocx } from './docx-export';
import { CancelledError, userMessage } from './errors';
import { base, cancelExtraction, docWorker, extractFile } from './files';
import { renderMarkdown } from './markdown';
import {
  EFFORT_LABELS,
  chatBody,
  effortOptions,
  fetchModels,
  generationCost,
  streamChat,
  type ChatMessage,
  type ChatResult,
  type Model,
} from './openrouter';
import { restore, stablePrefix } from './restore';
import { FIXED_INSTRUCTION, loadSettings, saveSettings } from './settings';
import { addUsage, deleteConversation, listConversations, loadConversation, localDay, saveConversation } from './store';
import type { AssistantMessage, Conversation, Extraction, UserMessage } from './types';

// GitHub Pages cannot send the headers that allow multi-core processing; the service worker adds them.
if (!crossOriginIsolated && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('./coi-sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(() => {
      if (sessionStorage.getItem('cj.isolated')) return;
      sessionStorage.setItem('cj.isolated', '1');
      location.reload();
    })
    .catch(console.error);
}

interface Draft {
  file: File;
  extraction?: Extraction;
  error?: string;
  working?: boolean;
}

const input = $<HTMLTextAreaElement>('input');
const fileInput = $<HTMLInputElement>('file-input');
const effortSelect = $<HTMLSelectElement>('effort');

let settings = loadSettings();
let models: Model[] = [];
let conv = newConversation();
let drafts: Draft[] = [];
let reading: Promise<void> = Promise.resolve();
let sending: { stop: () => void } | null = null;

function newConversation(): Conversation {
  return { id: crypto.randomUUID(), title: '', updated: Date.now(), session: '', keep: [], manual: [], messages: [] };
}

const isReading = () => drafts.some((d) => !d.extraction && !d.error);
const modelName = (id: string) => models.find((m) => m.id === id)?.name ?? id;

// ---------- Notices and progress ----------

function showError(message: string): void {
  $('error').querySelector('span')!.textContent = message;
  $('error').hidden = false;
}
const hideError = () => ($('error').hidden = true);
$('error').querySelector('button')!.onclick = hideError;

function showProgress(label: string, ratio: number | undefined, cancel?: () => void): void {
  $('progress').hidden = false;
  $('progress-label').textContent = label;
  const bar = $<HTMLProgressElement>('progress-bar');
  if (ratio === undefined) bar.removeAttribute('value');
  else bar.value = ratio;
  $('progress-cancel').hidden = !cancel;
  $('progress-cancel').onclick = cancel ?? null;
}
const hideProgress = () => ($('progress').hidden = true);

// ---------- Rendering ----------

function fileChip(name: string, extraction: Extraction): HTMLElement {
  const button = el('button', {
    type: 'button',
    title: 'Ver o texto obtido',
    onclick: () => previewDialog({ name, ...extraction }),
  });
  button.textContent = `📄 ${name}`;
  return el('span', { className: 'chip' }, button);
}

const note = (text: string) => el('p', { className: 'note' }, text);

function userBubble(message: UserMessage): HTMLElement {
  return el(
    'div',
    { className: 'message user' },
    ...message.files.map((f) => fileChip(f.name, f)),
    el('div', { className: 'text' }, message.text),
    ...message.files.flatMap((f) => f.notes.map((n) => note(`${f.name}: ${n}`))),
    ...message.skipped.map((s) => note(`Não incluído: ${s}`)),
  );
}

async function download(markdown: string): Promise<void> {
  try {
    const url = URL.createObjectURL(await markdownToDocx(markdown));
    el('a', { href: url, download: `resposta-${localDay(Date.now())}.docx` }).click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  } catch (error) {
    showError(userMessage(error, 'Não foi possível criar o ficheiro Word.'));
  }
}

function replyBlock(message: AssistantMessage): HTMLElement {
  const session = loadSession(conv.session);
  const text = restore(session, message.raw);
  const secrets = session.getEntries().map((e) => e.original);
  const unknown = session.unresolvedTokens(text);
  const meta = el(
    'div',
    { className: 'meta' },
    el('span', {}, modelName(message.model)),
    el('span', {}, message.cost === undefined ? 'Custo: a confirmar' : `Custo: ${money(message.cost)}`),
  );
  if (message.raw) {
    meta.append(el('button', { type: 'button', onclick: () => download(text) }, 'Descarregar (.docx)'));
  }
  return el(
    'div',
    { className: 'message' },
    el('div', { className: 'body' }, renderMarkdown(text, secrets)),
    ...(message.note ? [note(message.note)] : []),
    ...(unknown.length ? [note(`A resposta contém marcadores que não correspondem a nenhum valor: ${unknown.join(', ')}`)] : []),
    meta,
  );
}

function renderMessages(): void {
  const box = $('messages');
  box.replaceChildren(...conv.messages.map((m) => (m.role === 'user' ? userBubble(m) : replyBlock(m))));
  if (!conv.messages.length) {
    const welcome = el(
      'div',
      { className: 'welcome' },
      el('h1', {}, 'Como posso ajudar?'),
      el('p', {}, 'Escreva uma pergunta ou anexe documentos, imagens ou gravações de audiências.'),
    );
    if (!settings.apiKey) {
      welcome.append(
        el('button', { type: 'button', className: 'primary', onclick: () => openSettings() }, 'Começar: introduzir a chave da API'),
      );
    }
    box.append(welcome);
  }
  box.scrollTop = box.scrollHeight;
}

/** The reply being received. Placeholders are only shown once complete. */
function liveReply(): (raw: string) => void {
  const box = $('messages');
  const body = el('div', { className: 'body' }, el('p', { className: 'help' }, 'A pensar…'));
  box.append(el('div', { className: 'message' }, body));
  box.scrollTop = box.scrollHeight;
  const session = loadSession(conv.session);
  const secrets = session.getEntries().map((e) => e.original);
  let latest = '';
  let scheduled = false;
  return (raw) => {
    latest = raw;
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      const follow = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
      body.replaceChildren(renderMarkdown(restore(session, stablePrefix(latest)), secrets));
      if (follow) box.scrollTop = box.scrollHeight;
    }, 120);
  };
}

function renderDrafts(): void {
  $('drafts').replaceChildren(
    ...drafts.map((draft) => {
      const name = draft.file.name;
      const chip = draft.extraction ? fileChip(name, draft.extraction) : el('span', { className: 'chip' }, name);
      if (draft.error) {
        chip.classList.add('error');
        chip.append(`: ${draft.error}`);
      } else if (!draft.extraction) {
        chip.append(draft.working ? ' (a ler…)' : ' (em espera)');
      }
      chip.append(el('button', { type: 'button', title: 'Remover', onclick: () => removeDraft(draft) }, '×'));
      const notes = draft.extraction?.notes ?? [];
      return el('li', {}, chip, ...notes.map((n) => note(`${name}: ${n}`)));
    }),
  );
  updateControls();
}

async function renderSidebar(): Promise<void> {
  const all = await listConversations();
  $('conversations').replaceChildren(
    ...all.map((c) => {
      const open = el(
        'button',
        { type: 'button', className: 'open', disabled: !!sending, title: c.title, onclick: () => openConversation(c.id) },
        c.title || 'Conversa',
      );
      if (c.id === conv.id) open.setAttribute('aria-current', 'true');
      const remove = el(
        'button',
        { type: 'button', title: 'Apagar conversa', disabled: !!sending, onclick: () => removeConversation(c) },
        '×',
      );
      return el('div', {}, open, remove);
    }),
  );
}

function updateControls(): void {
  const send = $<HTMLButtonElement>('send');
  send.textContent = sending ? 'Parar' : isReading() ? 'A ler…' : 'Enviar';
  send.disabled = !sending && isReading();
  $<HTMLButtonElement>('attach').disabled = !!sending;
  $<HTMLButtonElement>('new-chat').disabled = !!sending;
  $<HTMLButtonElement>('open-settings').disabled = !!sending || isReading();

  const model = models.find((m) => m.id === settings.model);
  $('model-button').textContent = settings.model ? `${modelName(settings.model)} ▾` : 'Escolher modelo ▾';
  const efforts = model ? effortOptions(model) : null;
  effortSelect.hidden = !efforts?.length;
  if (model && efforts) {
    const preset = model.reasoning?.default_effort;
    effortSelect.replaceChildren(
      new Option(`Raciocínio: predefinido${preset ? ` (${EFFORT_LABELS[preset] ?? preset})` : ''}`, ''),
      ...efforts.map((e) => new Option(`Raciocínio: ${EFFORT_LABELS[e]}`, e)),
    );
    const chosen = settings.effort[model.id] ?? '';
    effortSelect.value = efforts.includes(chosen) ? chosen : '';
  }
}

function renderAll(): void {
  renderMessages();
  updateControls();
  void renderSidebar();
}

// ---------- Conversations ----------

async function openConversation(id: string): Promise<void> {
  const stored = await loadConversation(id);
  if (!stored || sending) return;
  conv = stored;
  hideError();
  $('sidebar').classList.remove('shown');
  renderAll();
}

function startConversation(): void {
  conv = newConversation();
  input.value = '';
  hideError();
  $('sidebar').classList.remove('shown');
  renderAll();
  input.focus();
}

async function removeConversation(c: Conversation): Promise<void> {
  if (!confirm(`Apagar a conversa «${c.title || 'Conversa'}»?`)) return;
  await deleteConversation(c.id);
  if (c.id === conv.id) startConversation();
  else await renderSidebar();
}

// ---------- Files ----------

function addFiles(files: Iterable<File>): void {
  if (sending) return;
  hideError();
  for (const file of files) {
    const draft: Draft = { file };
    drafts.push(draft);
    reading = reading.then(() => readDraft(draft));
  }
  renderDrafts();
}

async function readDraft(draft: Draft): Promise<void> {
  if (!drafts.includes(draft)) return;
  draft.working = true;
  renderDrafts();
  const cancel = () => removeDraft(draft);
  try {
    const progress = (label: string, ratio?: number) => {
      if (drafts.includes(draft)) showProgress(`${draft.file.name}: ${label}`, ratio, cancel);
    };
    progress('A ler o ficheiro…');
    draft.extraction = await extractFile(draft.file, settings, progress);
  } catch (error) {
    if (!(error instanceof CancelledError)) draft.error = userMessage(error, 'Não foi possível ler o ficheiro.');
  } finally {
    hideProgress();
    renderDrafts();
  }
}

function removeDraft(draft: Draft): void {
  drafts = drafts.filter((d) => d !== draft);
  if (draft.working && !draft.extraction && !draft.error) {
    cancelExtraction();
    hideProgress();
  }
  renderDrafts();
}

// ---------- Sending ----------

async function send(): Promise<void> {
  if (sending || isReading()) return;
  const ready = drafts.filter((d) => d.extraction);
  const skipped = drafts.filter((d) => d.error).map((d) => `${d.file.name} (${d.error})`);
  const text = input.value.trim();
  if (!text && !ready.length) {
    if (skipped.length) showError('Nenhum dos ficheiros pôde ser lido.');
    return;
  }
  if (!settings.apiKey) return void openSettings('Introduza primeiro a sua chave da API da OpenRouter.');
  if (!settings.model) return openModels();
  const modelId = settings.model;
  hideError();

  const current = conv;
  const stop = new AbortController();
  const cancel = () => {
    stop.abort();
    docWorker.terminate();
  };
  sending = { stop: cancel };
  updateControls();
  void renderSidebar();
  try {
    const model = models.find((m) => m.id === modelId);
    const outgoing: Outgoing = {
      personality: settings.personality,
      text,
      files: ready.map((d) => ({ name: d.file.name, ...d.extraction! })),
    };
    const texts = outgoingTexts(outgoing);
    showProgress('A anonimizar…', undefined, cancel);
    const detected = await docWorker.call<DetectedEntity[][]>(
      'detect',
      {
        base: base(),
        texts,
        model: settings.anonModel,
        anonDates: settings.anonDates,
        anonSensitive: settings.anonSensitive,
      },
      (label, ratio) => showProgress(label, ratio, cancel),
    );
    hideProgress();
    if (stop.signal.aborted) return;

    let rules: MaskRules = { keep: current.keep, manual: current.manual };
    if (settings.review) {
      const notes = skipped.map((s) => `Não incluído: ${s}.`);
      const reviewed = await reviewDialog(outgoing, detected, current.session, rules, notes, model?.context_length);
      if (!reviewed) return;
      rules = reviewed;
    }

    const session = loadSession(current.session);
    const { personality, content } = compose(outgoing.files, maskAll(session, texts, detected, rules));
    const history = current.messages.flatMap((m): ChatMessage[] => {
      const earlier = m.role === 'user' ? m.sent : m.raw;
      return earlier ? [{ role: m.role, content: maskText(session, earlier, [], rules) }] : [];
    });
    const messages: ChatMessage[] = [
      { role: 'system', content: [FIXED_INSTRUCTION, personality].filter(Boolean).join('\n\n') },
      ...history,
      { role: 'user', content },
    ];
    Object.assign(current, { keep: rules.keep, manual: rules.manual, session: session.serialize() });

    const user: UserMessage = { role: 'user', text, sent: content, files: outgoing.files, skipped };
    const chosen = settings.effort[modelId];
    const effort = model && effortOptions(model)?.includes(chosen) ? chosen : undefined;
    await streamReply(current, user, messages, modelId, effort, stop.signal);
  } catch (error) {
    if (!(error instanceof CancelledError)) showError(userMessage(error, 'Não foi possível enviar a mensagem.'));
  } finally {
    sending = null;
    hideProgress();
    updateControls();
    void renderSidebar();
  }
}

/** Adds the message to the conversation and empties the composer. Returns how to undo both. */
function commit(current: Conversation, user: UserMessage): () => void {
  const sent = drafts;
  const title = current.title;
  current.messages.push(user);
  current.title ||= (user.text || user.files[0]?.name || 'Conversa').slice(0, 60);
  current.updated = Date.now();
  input.value = '';
  drafts = [];
  renderDrafts();
  return () => {
    current.messages.pop();
    current.title = title;
    input.value = user.text;
    drafts = sent;
    renderDrafts();
  };
}

async function streamReply(
  current: Conversation,
  user: UserMessage,
  messages: ChatMessage[],
  modelId: string,
  effort: string | undefined,
  signal: AbortSignal,
): Promise<void> {
  const undo = commit(current, user);
  renderMessages();
  const update = liveReply();
  try {
    let result: ChatResult;
    try {
      result = await streamChat(settings.apiKey, chatBody(modelId, messages, effort, settings.zdr), signal, update);
    } catch (error) {
      undo();
      throw error;
    }
    if (!result.text) {
      undo();
      if (result.id) void recordUsage(result, modelId);
      if (!signal.aborted) showError(result.problem ?? 'O modelo não devolveu texto.');
      return;
    }
    current.messages.push({ role: 'assistant', raw: result.text, model: modelId, cost: result.cost, note: result.problem });
    current.updated = Date.now();
    await saveConversation(current);
    void recordUsage(result, modelId, current.id, current.messages.length - 1);
  } finally {
    renderMessages();
  }
}

async function recordUsage(result: ChatResult, model: string, conversationId?: string, index?: number): Promise<void> {
  let { cost, promptTokens, completionTokens } = result;
  if (cost === undefined && result.id) {
    const late = await generationCost(settings.apiKey, result.id);
    if (late) ({ cost, promptTokens, completionTokens } = late);
  }
  addUsage({ time: Date.now(), model, cost: cost ?? null, promptTokens, completionTokens });
  if (result.cost !== undefined || cost === undefined || conversationId === undefined) return;
  const target = conversationId === conv.id ? conv : await loadConversation(conversationId);
  const message = target?.messages[index!];
  if (!target || message?.role !== 'assistant' || !(await loadConversation(conversationId))) return;
  message.cost = cost;
  await saveConversation(target);
  if (target === conv && !sending) renderMessages();
}

// ---------- Settings and models ----------

async function openSettings(hint?: string): Promise<void> {
  const next = await settingsDialog(settings, hint);
  if (!next) return;
  settings = next;
  saveSettings(settings);
  renderAll();
}

async function loadModels(): Promise<void> {
  try {
    models = await fetchModels();
    // The saved model may no longer be offered.
    if (settings.model && !models.some((m) => m.id === settings.model)) settings.model = '';
    updateControls();
    renderMessages();
  } catch (error) {
    showError(userMessage(error, 'Não foi possível obter a lista de modelos.'));
  }
}

async function openModels(): Promise<void> {
  if (!models.length) await loadModels();
  if (!models.length) return;
  modelDialog(models, settings, (model) => {
    settings.model = model.id;
    saveSettings(settings);
    updateControls();
  });
}

// ---------- Events ----------

setupDialogs();
$('composer').onsubmit = (event) => {
  event.preventDefault();
  if (sending) sending.stop();
  else void send();
};
input.onkeydown = (event) => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  void send();
};
input.onpaste = (event) => {
  const files = [...(event.clipboardData?.files ?? [])];
  // Text copied from Word also carries a picture of itself: keep the text then.
  if (files.length && !event.clipboardData?.getData('text/plain')) {
    event.preventDefault();
    addFiles(files);
  }
};
$('attach').onclick = () => fileInput.click();
fileInput.onchange = () => {
  addFiles(fileInput.files ?? []);
  fileInput.value = '';
};
const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');
document.ondragover = (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  $('composer').classList.add('dragging');
};
document.ondragleave = (event) => {
  if (!event.relatedTarget) $('composer').classList.remove('dragging');
};
document.ondrop = (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  $('composer').classList.remove('dragging');
  addFiles(event.dataTransfer!.files);
};
effortSelect.onchange = () => {
  settings.effort[settings.model] = effortSelect.value;
  saveSettings(settings);
};
$('model-button').onclick = () => void openModels();
$('open-settings').onclick = () => void openSettings();
$('open-usage').onclick = usageDialog;
$('new-chat').onclick = startConversation;
$('toggle-sidebar').onclick = () => $('sidebar').classList.toggle('shown');
window.onbeforeunload = (event) => {
  if (sending || isReading()) event.preventDefault();
};

async function start(): Promise<void> {
  // Ask the browser not to evict the downloaded models.
  void navigator.storage?.persist?.();
  renderAll();
  await loadModels();
  if (!settings.apiKey) void openSettings();
}

void start();
