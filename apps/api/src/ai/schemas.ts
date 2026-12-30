import { aiSpecialMovementKindSchema } from '@finapp/shared';
import { z } from 'zod';

/** Respostas estruturadas devolvidas pelo provedor de IA (sempre validadas com Zod). */
export const rawImportSuggestionItemSchema = z.object({
  id: z.string().min(1),
  category: z.string().nullable().optional(),
  suggestedNewCategory: z.string().trim().max(40).nullable().optional(),
  suggestedParentCategory: z.string().trim().max(40).nullable().optional(),
  specialKind: aiSpecialMovementKindSchema.nullable().optional(),
  confidence: z.number().min(0).max(1).default(0.6),
  reason: z.string().max(240).default(''),
});
export type RawImportSuggestionItem = z.infer<typeof rawImportSuggestionItemSchema>;

export const rawImportSuggestionsSchema = z.object({
  items: z.array(rawImportSuggestionItemSchema),
});

function trimNullableStr(v: unknown, maxLen: number): string | null | undefined {
  if (v === null || v === undefined) return v;
  if (typeof v !== 'string') return undefined;
  const t = v.trim();
  return t ? t.slice(0, maxLen) : null;
}

/**
 * Valida cada sugestão individualmente e trunca textos longos, evitando que um único
 * campo malformado descarte todo o lote de 10 linhas devolvido pela IA.
 */
export function parseRawImportSuggestions(input: unknown): RawImportSuggestionItem[] {
  if (!input || typeof input !== 'object') return [];
  const rawList = (input as { items?: unknown }).items;
  if (!Array.isArray(rawList)) return [];
  const valid: RawImportSuggestionItem[] = [];
  for (const raw of rawList) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const rawConf = Number(obj.confidence);
    const normalized = {
      id: typeof obj.id === 'string' ? obj.id.trim() : '',
      category: trimNullableStr(obj.category, 120),
      suggestedNewCategory: trimNullableStr(obj.suggestedNewCategory, 40),
      suggestedParentCategory: trimNullableStr(obj.suggestedParentCategory, 40),
      specialKind: obj.specialKind ?? null,
      confidence: Number.isFinite(rawConf) ? Math.max(0, Math.min(1, rawConf)) : 0.6,
      reason: typeof obj.reason === 'string' ? obj.reason.trim().slice(0, 240) : '',
    };
    const parsed = rawImportSuggestionItemSchema.safeParse(normalized);
    if (parsed.success) valid.push(parsed.data);
  }
  return valid;
}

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
    const normalizedDesc = parsed.data.description.normalize('NFD').replace(/\p{Diacritic}/gu, '');
    if (BALANCE_DESC_RE.test(normalizedDesc)) continue;
    valid.push(parsed.data);
  }
  return valid;
}
