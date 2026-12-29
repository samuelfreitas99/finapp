import { z } from 'zod';

export const assistantAskBodySchema = z.object({
  message: z.string().trim().min(1).max(1000),
  history: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().max(2000),
      }),
    )
    .max(12)
    .default([]),
});
export type AssistantAskBody = z.input<typeof assistantAskBodySchema>;

export const assistantAskResponseSchema = z.object({
  mode: z.enum(['ai', 'disabled', 'unavailable']),
  reply: z.string(),
  toolsUsed: z.array(z.string()),
  generatedAt: z.string(),
});
export type AssistantAskResponse = z.infer<typeof assistantAskResponseSchema>;
