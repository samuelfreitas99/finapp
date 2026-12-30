import { z } from 'zod';
import { assistantProposedActionSchema } from './assistant';

export const aiStatusSchema = z.object({
  enabled: z.boolean(),
  available: z.boolean(),
});
export type AiStatus = z.infer<typeof aiStatusSchema>;

export const aiSpecialMovementKindSchema = z.enum([
  'income',
  'expense',
  'own_transfer',
  'loan_given',
  'loan_received',
  'loan_repayment_received',
  'loan_repayment_paid',
  'reimbursement',
  'refund',
  'third_party_transit',
]);
export type AiSpecialMovementKind = z.infer<typeof aiSpecialMovementKindSchema>;

export const aiImportSuggestionSchema = z.object({
  importKey: z.string().min(1),
  categoryId: z.uuid().nullable(),
  categoryName: z.string().nullable(),
  /** Nome sugerido para criar uma nova categoria quando nenhuma existente se encaixa bem. */
  suggestedNewCategory: z.string().trim().min(1).max(40).nullable().optional(),
  /** Categoria principal existente quando a sugestão é criar uma subcategoria. */
  suggestedParentCategory: z.string().trim().min(1).max(40).nullable().optional(),
  specialKind: aiSpecialMovementKindSchema.nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(240),
});
export type AiImportSuggestion = z.infer<typeof aiImportSuggestionSchema>;

export const AI_MEMORY_KINDS = ['preference', 'habit', 'rule_note', 'profile'] as const;
export type AiMemoryKind = (typeof AI_MEMORY_KINDS)[number];

export const aiMemorySchema = z.object({
  id: z.uuid(),
  kind: z.enum(AI_MEMORY_KINDS),
  content: z.string(),
  source: z.enum(['user', 'learned']),
  active: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AiMemory = z.infer<typeof aiMemorySchema>;

export const createAiMemoryBodySchema = z.object({
  kind: z.enum(AI_MEMORY_KINDS).default('preference'),
  content: z.string().trim().min(3).max(300),
});
export type CreateAiMemoryBody = z.input<typeof createAiMemoryBodySchema>;

export const updateAiMemoryBodySchema = z
  .object({
    kind: z.enum(AI_MEMORY_KINDS),
    content: z.string().trim().min(3).max(300),
    active: z.boolean(),
  })
  .partial();
export type UpdateAiMemoryBody = z.input<typeof updateAiMemoryBodySchema>;

export const aiMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  toolsUsed: z.array(z.string()),
  mode: z.string().nullable(),
  proposedAction: assistantProposedActionSchema.nullable().optional(),
  createdAt: z.string(),
});
export type AiMessage = z.infer<typeof aiMessageSchema>;

export const aiConversationSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AiConversation = z.infer<typeof aiConversationSchema>;

export const aiConversationDetailSchema = aiConversationSchema.extend({
  messages: z.array(aiMessageSchema),
  hasMore: z.boolean().optional(),
  nextBefore: z.string().nullable().optional(),
});
export type AiConversationDetail = z.infer<typeof aiConversationDetailSchema>;
