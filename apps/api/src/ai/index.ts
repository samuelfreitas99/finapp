import type { AiConfig } from '../config';
import { createNoneAiProvider } from './none';
import { createOllamaAiProvider } from './ollama';
import type { AiLogger, AiProvider } from './provider';

export * from './format';
export * from './provider';
export * from './none';
export * from './ollama';
export * from './queue';
export * from './redact';
export * from './schemas';

export function createAiProvider(config: AiConfig, logger?: AiLogger): AiProvider {
  if (config.provider === 'ollama' && config.model.trim()) {
    return createOllamaAiProvider({
      url: config.url,
      model: config.model,
      timeoutMs: config.timeoutMs,
      ...(logger ? { logger } : {}),
    });
  }
  return createNoneAiProvider();
}
