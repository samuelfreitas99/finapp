import { z } from 'zod';
import { isoDateSchema } from './common';

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use o formato AAAA-MM');

export const commitmentsQuerySchema = z.object({
  from: yearMonth.optional(),
  to: yearMonth.optional(),
});

export const commitmentKindSchema = z.enum([
  'invoice',
  'installment',
  'debt',
  'recurrence',
  'other',
]);
export type CommitmentKind = z.infer<typeof commitmentKindSchema>;

export const commitmentStatusSchema = z.enum(['overdue', 'upcoming', 'paid']);
export type CommitmentStatus = z.infer<typeof commitmentStatusSchema>;

export const commitmentItemSchema = z.object({
  id: z.string(),
  kind: commitmentKindSchema,
  status: commitmentStatusSchema,
  month: yearMonth,
  date: isoDateSchema,
  description: z.string(),
  amount: z.int(),
  remaining: z.int(),
  /** Valor líquido de itens de terceiros nesta fatura (já incluído em `amount`). */
  thirdPartyAmount: z.int().default(0),
  accountId: z.uuid().nullable(),
  accountName: z.string().nullable(),
  cardId: z.uuid().nullable(),
  cardName: z.string().nullable(),
  transactionId: z.uuid().nullable(),
  debtId: z.uuid().nullable(),
  installmentPlanId: z.uuid().nullable(),
  invoiceMonth: yearMonth.nullable(),
  /** Parcelas de parcelamentos contidas nesta fatura (quando `kind === 'invoice'`). */
  installments: z.array(
    z.object({
      planId: z.uuid().nullable(),
      description: z.string(),
      amount: z.int(),
    }),
  ),
});
export type CommitmentItem = z.infer<typeof commitmentItemSchema>;

export const commitmentMonthSchema = z.object({
  month: yearMonth,
  total: z.int(),
  remaining: z.int(),
  paid: z.int(),
  items: z.array(commitmentItemSchema),
});

export const commitmentsResponseSchema = z.object({
  today: isoDateSchema,
  from: yearMonth,
  to: yearMonth,
  overdue: z.array(commitmentItemSchema),
  months: z.array(commitmentMonthSchema),
});
export type CommitmentsResponse = z.infer<typeof commitmentsResponseSchema>;
