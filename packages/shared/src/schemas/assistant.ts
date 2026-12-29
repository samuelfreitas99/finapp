import { z } from 'zod';

export const assistantAskBodySchema = z.object({
  message: z.string().trim().min(1).max(1000),
  conversationId: z.uuid().optional(),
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

export const assistantProposedActionSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('create_entry'),
    kind: z.enum(['expense', 'income', 'transfer', 'reimbursement', 'third_party']),
    amount: z.int().positive().nullable(),
    description: z.string(),
    date: z.string(),
    accountId: z.uuid().nullable(),
    toAccountId: z.uuid().nullable(),
    cardId: z.uuid().nullable(),
    categoryId: z.uuid().nullable(),
    installments: z.int().min(1).max(48).nullable(),
    missingFields: z.array(z.string()),
  }),
  z.object({
    type: z.literal('create_reminder'),
    title: z.string(),
    dueAt: z.string().nullable(),
    repeat: z.enum(['none', 'daily', 'weekly', 'monthly', 'yearly']),
  }),
]);
export type AssistantProposedAction = z.infer<typeof assistantProposedActionSchema>;

export const assistantAskResponseSchema = z.object({
  mode: z.enum(['ai', 'disabled', 'unavailable']),
  reply: z.string(),
  toolsUsed: z.array(z.string()),
  generatedAt: z.string(),
  conversationId: z.uuid().optional(),
  proposedAction: assistantProposedActionSchema.nullable().optional(),
});
export type AssistantAskResponse = z.infer<typeof assistantAskResponseSchema>;
