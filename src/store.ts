import { clear, createStore, del, entries, get, set, type UseStore } from 'idb-keyval';
import { MODEL_DATABASE } from './model-cache';
import type { Conversation } from './types';

// A database of our own: Tesseract.js keeps its data in the library's default one.
let store: UseStore | undefined;
const db = () => (store ??= createStore('chat-juizes', 'conversations'));

export async function listConversations(): Promise<Conversation[]> {
  const all = await entries<string, Conversation>(db());
  return all.map(([, c]) => c).sort((a, b) => b.updated - a.updated);
}

export const loadConversation = (id: string) => get<Conversation>(id, db());
export const saveConversation = (c: Conversation) => set(c.id, c, db());
export const deleteConversation = (id: string) => del(id, db());

export interface UsageEntry {
  time: number;
  model: string;
  /** US dollars; null when OpenRouter did not report it. */
  cost: number | null;
  promptTokens: number;
  completionTokens: number;
}

const USAGE_KEY = 'cj.usage';

export function loadUsage(): UsageEntry[] {
  try {
    return JSON.parse(localStorage.getItem(USAGE_KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function addUsage(entry: UsageEntry): void {
  localStorage.setItem(USAGE_KEY, JSON.stringify([...loadUsage(), entry]));
}

export interface DayUsage {
  day: string;
  requests: number;
  cost: number;
  unknown: number;
  tokens: number;
}

export function localDay(time: number): string {
  const d = new Date(time);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function usageByDay(list: UsageEntry[]): DayUsage[] {
  const days = new Map<string, DayUsage>();
  for (const e of list) {
    const day = localDay(e.time);
    const d = days.get(day) ?? { day, requests: 0, cost: 0, unknown: 0, tokens: 0 };
    d.requests++;
    d.cost += e.cost ?? 0;
    if (e.cost === null) d.unknown++;
    d.tokens += e.promptTokens + e.completionTokens;
    days.set(day, d);
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day));
}

export async function wipeAll(): Promise<void> {
  localStorage.clear();
  await clear(db());
  if ('caches' in self) for (const name of await caches.keys()) await caches.delete(name);
  // Tesseract keeps its language data here.
  indexedDB.deleteDatabase('keyval-store');
  indexedDB.deleteDatabase(MODEL_DATABASE);
}
