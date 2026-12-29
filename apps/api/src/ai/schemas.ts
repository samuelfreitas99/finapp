import { aiSpecialMovementKindSchema } from '@finapp/shared';
import { z } from 'zod';

/** Respostas estruturadas devolvidas pelo provedor de IA (sempre validadas com Zod). */
export const rawImportSuggestionsSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      category: z.string().nullable().optional(),
      suggestedNewCategory: z.string().trim().max(40).nullable().optional(),
      suggestedParentCategory: z.string().trim().max(40).nullable().optional(),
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

export const rawPdfRowSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(1).max(240),
  signedAmountCents: z
    .number()
    .int()
    .refine((n) => n !== 0),
});

export const rawPdfRowsSchema = z.object({
  rows: z.array(rawPdfRowSchema),
});
export type RawPdfRow = z.infer<typeof rawPdfRowSchema>;

const BALANCE_DESC_RE = /\bsaldo\s+(anterior|atual|final|(?:do\s+)?dia|disponivel)\b/i;

/**
 * Valida cada linha individualmente para que uma linha de saldo (`SALDO DIA 0,00`) ou
 * ruído isolado devolvido pela IA nunca invalide o restante do extrato.
 */
export function parseRawPdfRows(input: unknown): RawPdfRow[] {
  if (!input || typeof input !== 'object') return [];
  const rawList = (input as { rows?: unknown }).rows;
  if (!Array.isArray(rawList)) return [];
  const valid: RawPdfRow[] = [];
  for (const item of rawList) {
    const parsed = rawPdfRowSchema.safeParse(item);
    if (!parsed.success) continue;
    if (BALANCE_DESC_RE.test(parsed.data.description)) continue;
    valid.push(parsed.data);
  }
  return valid;
}
