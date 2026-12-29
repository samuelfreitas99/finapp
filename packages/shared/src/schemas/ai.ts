import { z } from 'zod';

export const aiStatusSchema = z.object({
  enabled: z.boolean(),
  provider: z.enum(['none', 'ollama']),
  model: z.string().nullable(),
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
  specialKind: aiSpecialMovementKindSchema.nullable(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(240),
});
export type AiImportSuggestion = z.infer<typeof aiImportSuggestionSchema>;
