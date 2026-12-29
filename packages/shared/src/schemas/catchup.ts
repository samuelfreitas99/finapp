import { z } from 'zod';
import { isoDateSchema } from './common';

export const catchUpAccountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.string(),
  balance: z.int(),
  lastUpdatedAt: isoDateSchema,
  lastReconciledAt: isoDateSchema.nullable(),
  lastImportedDate: isoDateSchema.nullable().default(null),
  lastImportedAt: isoDateSchema.nullable().default(null),
  daysStale: z.int(),
  stale: z.boolean(),
});

export const catchUpInvoiceSchema = z.object({
  cardId: z.uuid(),
  cardName: z.string(),
  referenceMonth: z.string(),
  closingDate: isoDateSchema,
  dueDate: isoDateSchema,
  status: z.enum(['closed', 'overdue', 'partial']),
  total: z.int(),
  paid: z.int(),
  remaining: z.int(),
  paymentAccountId: z.uuid().nullable(),
  importedItemsCount: z.int().default(0),
  lastImportedAt: isoDateSchema.nullable().default(null),
});

export const catchUpPlannedSchema = z.object({
  id: z.uuid(),
  date: isoDateSchema,
  type: z.enum(['income', 'expense', 'transfer_in', 'transfer_out']),
  amount: z.int(),
  description: z.string(),
  accountId: z.uuid(),
  accountName: z.string(),
  estimated: z.boolean(),
  recurrenceId: z.uuid().nullable(),
  debtInstallmentId: z.uuid().nullable(),
});

export const catchUpOverdueMonthSchema = z.object({
  month: z.string(),
  items: z.array(catchUpPlannedSchema),
  totalExpense: z.int(),
  totalIncome: z.int(),
});

export const catchUpStatusSchema = z.object({
  today: isoDateSchema,
  appStaleDays: z.int(),
  maxAccountStaleDays: z.int(),
  accounts: z.array(catchUpAccountSchema),
  unpaidInvoices: z.array(catchUpInvoiceSchema),
  cardsWithoutPaymentAccount: z.array(
    z.object({
      cardId: z.uuid(),
      cardName: z.string(),
    }),
  ),
  overdueByMonth: z.array(catchUpOverdueMonthSchema),
  overdueCount: z.int(),
  variableEntries: z.array(catchUpPlannedSchema),
  totalPending: z.int(),
  needsCatchUp: z.boolean(),
  estimatedMinutes: z.int(),
});
export type CatchUpStatus = z.infer<typeof catchUpStatusSchema>;

export const catchUpSettleBatchBodySchema = z.object({
  ids: z.array(z.uuid()).min(1).max(200),
});
export type CatchUpSettleBatchBody = z.infer<typeof catchUpSettleBatchBodySchema>;
