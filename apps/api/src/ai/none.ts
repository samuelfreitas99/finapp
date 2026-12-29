import type { AiChatResponse, AiProvider } from './provider';

/** Provedor nulo (padrão): o FinApp funciona 100% sem IA. */
export function createNoneAiProvider(): AiProvider {
  return {
    provider: 'none',
    model: null,
    isEnabled: () => false,
    health: async () => false,
    suggestImportLines: async () => [],
    parseQuickEntry: async () => null,
    parseReceiptImage: async () => null,
    chatWithTools: async (): Promise<AiChatResponse> => ({ content: '', toolCalls: [] }),
    extractPdfRows: async () => [],
    extractPdfImageRows: async () => [],
    summarizeInsights: async () => null,
  };
}
