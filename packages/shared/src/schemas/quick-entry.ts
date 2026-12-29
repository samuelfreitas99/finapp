import { z } from 'zod';
import { isoDateSchema } from './common';

export const quickEntryParseBodySchema = z.object({
  text: z.string().trim().min(2).max(400),
});

export const quickEntryImageBodySchema = z.object({
  /** Imagem em base64 (JPEG/PNG/WebP já redimensionada no cliente, máx. ~2 MB binário). */
  imageBase64: z.string().trim().min(64).max(2_800_000),
});

export const quickEntryKindSchema = z.enum([
  'expense',
  'income',
  'transfer',
  'loan_given',
  'loan_received',
  'reimbursement',
  'third_party',
]);

export const quickEntryParseResponseSchema = z.object({
  source: z.enum(['deterministic', 'ai']),
  parsed: z.object({
    kind: quickEntryKindSchema,
    amount: z.int().positive().nullable(),
    description: z.string(),
    date: isoDateSchema,
    accountId: z.uuid().nullable(),
    toAccountId: z.uuid().nullable(),
    cardId: z.uuid().nullable(),
    categoryId: z.uuid().nullable(),
    contactId: z.uuid().nullable(),
    installments: z.int().min(1).max(48).nullable(),
    missingFields: z.array(z.string()),
    confidence: z.number(),
  }),
});
export type QuickEntryParseResponse = z.infer<typeof quickEntryParseResponseSchema>;
