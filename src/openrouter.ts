import { UserError } from './errors';

const API = 'https://openrouter.ai/api/v1';

export interface Model {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { output_modalities?: string[] };
  reasoning?: { supported_efforts?: string[] | null; default_effort?: string; mandatory?: boolean };
  benchmarks?: { artificial_analysis?: { legal_index?: number | null } };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatResult {
  text: string;
  id?: string;
  cost?: number;
  promptTokens: number;
  completionTokens: number;
  /** Set when the reply did not finish normally. */
  problem?: string;
}

export const legalIndex = (m: Model) => m.benchmarks?.artificial_analysis?.legal_index ?? null;

export function textModels(all: Model[]): Model[] {
  return all
    // ":batch" models only work through the asynchronous Batch API, which this app does not use.
    .filter((m) => m.architecture?.output_modalities?.join() === 'text' && !m.id.endsWith(':batch'))
    .sort((a, b) => (legalIndex(b) ?? -1) - (legalIndex(a) ?? -1) || a.name.localeCompare(b.name, 'pt'));
}

const EFFORT_ORDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

export const EFFORT_LABELS: Record<string, string> = {
  none: 'desativado',
  minimal: 'mínimo',
  low: 'baixo',
  medium: 'médio',
  high: 'alto',
  xhigh: 'muito alto',
  max: 'máximo',
};

/** Effort levels to offer, or null to hide the picker. */
export function effortOptions(model: Model): string[] | null {
  const reasoning = model.reasoning;
  if (!reasoning || reasoning.supported_efforts === undefined) return null;
  const list = reasoning.supported_efforts ?? EFFORT_ORDER;
  return EFFORT_ORDER.filter((e) => list.includes(e) && !(e === 'none' && reasoning.mandatory));
}

export async function fetchModels(): Promise<Model[]> {
  const res = await request(`${API}/models`);
  const body = await res.json();
  return textModels(body.data);
}

export function explainError(status: number, message = ''): string {
  if (/no endpoints|no allowed providers|data policy|zero data retention|ZDR/i.test(message)) {
    return 'Nenhum fornecedor deste modelo cumpre os requisitos de privacidade (sem recolha de dados e, se ativa, Retenção Zero de Dados). Escolha outro modelo.';
  }
  if (/context|too long|maximum.*tokens|prompt is too large/i.test(message) && status < 500) {
    return 'O conteúdo é demasiado longo para este modelo. Envie menos texto, comece uma nova conversa ou escolha um modelo com maior contexto.';
  }
  if (status === 401) return 'A chave da API não é válida. Verifique-a nas Definições.';
  if (status === 402) return 'Saldo insuficiente na OpenRouter. Carregue créditos em openrouter.ai.';
  if (status === 403) return 'O pedido foi recusado (restrições da conta ou moderação do fornecedor).';
  if (status === 408) return 'O pedido demorou demasiado tempo. Tente novamente.';
  if (status === 413) return 'O conteúdo é demasiado grande. Envie menos ficheiros de uma vez.';
  if (status === 429) return 'Foi atingido o limite de pedidos. Aguarde um momento e tente novamente.';
  if (status >= 500) return 'O fornecedor do modelo está indisponível. Tente novamente ou escolha outro modelo.';
  return `A OpenRouter devolveu um erro (código ${status}). Tente novamente ou escolha outro modelo.`;
}

async function request(url: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new UserError('Não foi possível contactar a OpenRouter. Verifique a ligação à Internet.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detail = [body?.error?.message, body?.error?.metadata?.raw].filter(Boolean).join(' ');
    throw new UserError(explainError(res.status, detail));
  }
  return res;
}

const headers = (key: string) => ({ Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' });

export function providerPreferences(zdr: boolean) {
  return { data_collection: 'deny' as const, ...(zdr ? { zdr: true } : {}) };
}

export function chatBody(model: string, messages: ChatMessage[], effort: string | undefined, zdr: boolean) {
  return {
    model,
    messages,
    stream: true,
    provider: providerPreferences(zdr),
    ...(effort ? { reasoning: { effort } } : {}),
  };
}

export function sseParser(onData: (data: string) => void): (chunk: string) => void {
  let buffer = '';
  return (chunk) => {
    buffer += chunk;
    let end: number;
    while ((end = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, end).trimEnd();
      buffer = buffer.slice(end + 1);
      if (line.startsWith('data:')) onData(line.slice(5).trim());
    }
  };
}

/**
 * Streams a reply. Never throws once text has arrived: a partial reply is returned with `problem` set.
 */
export async function streamChat(
  key: string,
  body: ReturnType<typeof chatBody>,
  signal: AbortSignal,
  onText: (full: string) => void,
): Promise<ChatResult> {
  const result: ChatResult = { text: '', promptTokens: 0, completionTokens: 0 };
  let finished = false;
  try {
    const res = await request(`${API}/chat/completions`, {
      method: 'POST',
      headers: headers(key),
      body: JSON.stringify(body),
      signal,
    });
    const parse = sseParser((data) => {
      if (data === '[DONE]') {
        finished = true;
        return;
      }
      const chunk = JSON.parse(data);
      result.id ??= chunk.id;
      if (chunk.usage) {
        result.cost = chunk.usage.cost ?? result.cost;
        result.promptTokens = chunk.usage.prompt_tokens ?? 0;
        result.completionTokens = chunk.usage.completion_tokens ?? 0;
      }
      if (chunk.error) throw new UserError(explainError(Number(chunk.error.code) || 502, chunk.error.message));
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason === 'length') result.problem = 'A resposta ficou incompleta por ter atingido o limite de tamanho.';
      if (choice?.finish_reason === 'content_filter') result.problem = 'A resposta foi interrompida pelo filtro de conteúdo do fornecedor.';
      if (choice?.finish_reason) finished = true;
      if (choice?.delta?.content) {
        result.text += choice.delta.content;
        onText(result.text);
      }
    });
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parse(value);
    }
    if (!finished) result.problem = 'A ligação foi interrompida antes do fim da resposta.';
  } catch (err) {
    const aborted = signal.aborted;
    if (!result.text && !result.id && !aborted) {
      throw err instanceof UserError ? err : new UserError('A ligação foi interrompida. Tente novamente.');
    }
    result.problem = aborted
      ? 'Resposta interrompida por si.'
      : err instanceof UserError
        ? err.message
        : 'A ligação foi interrompida antes do fim da resposta.';
  }
  if (!result.text && !result.problem) result.problem = 'O modelo não devolveu texto. Tente novamente ou escolha outro modelo.';
  return result;
}

/** Cost of a generation whose stream was cut short. OpenRouter needs a few seconds to record it. */
export async function generationCost(key: string, id: string) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000 * (attempt + 1)));
    try {
      const res = await request(`${API}/generation?id=${encodeURIComponent(id)}`, { headers: headers(key) });
      const { data } = await res.json();
      return {
        cost: data.total_cost as number,
        promptTokens: (data.tokens_prompt ?? 0) as number,
        completionTokens: (data.tokens_completion ?? 0) as number,
      };
    } catch {
      // Not recorded yet.
    }
  }
  return null;
}

export async function checkKey(key: string): Promise<{ remaining: number | null }> {
  const res = await request(`${API}/key`, { headers: headers(key) });
  const { data } = await res.json();
  return { remaining: data?.limit_remaining ?? null };
}
