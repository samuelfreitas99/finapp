import type { AiImportSuggestion } from '@finapp/shared';
import type { AiProviderKind } from '../config';
import type { RawPdfRow, RawQuickEntry } from './schemas';

export type { AiImportSuggestion, AiProviderKind };

export interface AiCategoryOption {
  id: string;
  name: string;
  kind: 'income' | 'expense';
  parentName?: string | null;
}

export interface AiImportLineInput {
  id: string;
  description: string;
  amount: number;
  type: 'income' | 'expense';
  date: string;
}

export interface AiImportExample {
  description: string;
  categoryName: string;
  type: 'income' | 'expense';
}

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: { function: { name: string; arguments: Record<string, unknown> } }[];
}

export interface AiChatResponse {
  content: string;
  toolCalls: AiToolCall[];
}

export interface AiLogger {
  info?: (obj: object, msg?: string) => void;
  warn?: (obj: object, msg?: string) => void;
  error?: (obj: object, msg?: string) => void;
}

/**
 * Interface desacoplada para provedores de IA (local via Ollama ou futuro provedor online,
 * sempre opcional e desligado por padrão). Nenhuma operação escreve no banco diretamente.
 * @see docs/decisoes.md › ADR-024
 */
export interface AiProvider {
  readonly provider: AiProviderKind;
  readonly model: string | null;
  isEnabled(): boolean;
  health(): Promise<boolean>;
  suggestImportLines(
    lines: readonly AiImportLineInput[],
    categories: readonly AiCategoryOption[],
    examples: readonly AiImportExample[],
    opts?: { signal?: AbortSignal; userMemories?: readonly string[] },
  ): Promise<AiImportSuggestion[]>;
  parseQuickEntry(
    text: string,
    context: {
      today: string;
      accounts: readonly string[];
      cards: readonly string[];
      categories: readonly string[];
      contacts: readonly string[];
    },
  ): Promise<RawQuickEntry | null>;
  parseReceiptImage(
    imageBase64: string,
    context: {
      today: string;
      accounts: readonly string[];
      cards: readonly string[];
      categories: readonly string[];
      contacts: readonly string[];
    },
  ): Promise<RawQuickEntry | null>;
  chatWithTools(
    messages: readonly AiChatMessage[],
    tools: readonly AiToolDefinition[],
    opts?: { maxTokens?: number; numCtx?: number },
  ): Promise<AiChatResponse>;
  /** Streaming NDJSON opcional para respostas progressivas no chat (sem ferramentas). */
  chatStream?(
    messages: readonly AiChatMessage[],
    opts?: { maxTokens?: number; numCtx?: number },
    onDelta?: (chunk: string) => void,
  ): Promise<string>;
  extractPdfRows(text: string): Promise<RawPdfRow[]>;
  /** Extrai lançamentos diretamente de imagens (prints ou páginas renderizadas de PDF sem texto). */
  extractPdfImageRows?(
    imagesBase64: readonly string[],
    opts: { referenceYear: number; isCard: boolean },
  ): Promise<RawPdfRow[]>;
  summarizeInsights(summaryData: Record<string, unknown>): Promise<string | null>;
}
