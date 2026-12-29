import { aiSpecialMovementKindSchema } from '@finapp/shared';
import { z } from 'zod';

/** Respostas estruturadas devolvidas pelo provedor de IA (sempre validadas com Zod). */
export const rawImportSuggestionsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      category: z.string().nullable().optional(),
      specialKind: aiSpecialMovementKindSchema.nullable().optional(),
      confidence: z.number().min(0).max(1).default(0.6),
      reason: z.string().max(240).default(''),
    }),
  ),
});

export const rawQuickEntrySchema = z.object({
  kind: z.enum([
    'expense',
    'income',
    'transfer',
    'loan_given',
    'loan_received',
    'reimbursement',
    'third_party',
  ]),
  amountCents: z.number().int().positive().nullable().optional(),
  description: z.string().trim().min(1).max(160).nullable().optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  accountHint: z.string().max(80).nullable().optional(),
  toAccountHint: z.string().max(80).nullable().optional(),
  cardHint: z.string().max(80).nullable().optional(),
  categoryHint: z.string().max(80).nullable().optional(),
  contactHint: z.string().max(80).nullable().optional(),
  installments: z.number().int().min(1).max(420).nullable().optional(),
  confidence: z.number().min(0).max(1).default(0.6),
});
export type RawQuickEntry = z.infer<typeof rawQuickEntrySchema>;

export const rawPdfRowsSchema = z.object({
  rows: z.array(
    z.object({
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      description: z.string().trim().min(1).max(240),
      signedAmountCents: z
        .number()
        .int()
        .refine((n) => n !== 0),
    }),
  ),
});
export type RawPdfRow = z.infer<typeof rawPdfRowsSchema>['rows'][number];
