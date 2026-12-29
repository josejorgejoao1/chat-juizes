export type AnonModel = 'bardsai' | 'gliner2-pii-yethdev';
export type SttModel = 'tiny' | 'base' | 'small' | 'large-v3-turbo';

export interface Settings {
  apiKey: string;
  personality: string;
  model: string;
  effort: Record<string, string>;
  review: boolean;
  ocr: boolean;
  anonDates: boolean;
  anonSensitive: boolean;
  anonModel: AnonModel;
  sttModel: SttModel;
  speakers: boolean;
  webgpu: boolean;
  zdr: boolean;
}

export type FileKind = 'pdf' | 'docx' | 'doc' | 'xlsx' | 'image' | 'audio' | 'text';

/** Text obtained from a file on this computer. The file itself is never sent anywhere. */
export interface Extraction {
  kind: FileKind;
  text: string;
  /** Short Portuguese notes about what was left out. */
  notes: string[];
  ocr: boolean;
  speech: boolean;
}

export interface Attachment extends Extraction {
  name: string;
}

export interface UserMessage {
  role: 'user';
  /** What the user typed (real values, shown on screen only). */
  text: string;
  /** Anonymised content as sent to the API. */
  sent: string;
  files: Attachment[];
  /** Files that could not be read and were left out. */
  skipped: string[];
}

export interface AssistantMessage {
  role: 'assistant';
  /** Reply as received, still with placeholders. */
  raw: string;
  model: string;
  cost?: number;
  note?: string;
}

export type Message = UserMessage | AssistantMessage;

export interface Conversation {
  id: string;
  title: string;
  updated: number;
  /** Serialised placeholder table (AnonymizationSession). */
  session: string;
  /** Values the user chose to leave visible. */
  keep: string[];
  /** Values the user asked to always hide. */
  manual: string[];
  messages: Message[];
}

export type Progress = (label: string, ratio?: number) => void;
