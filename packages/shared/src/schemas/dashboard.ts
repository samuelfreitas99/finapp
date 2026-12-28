import { z } from 'zod';
import { INVOICE_STATUSES } from '../enums';
import { isoDateSchema } from './common';
import { transactionSchema } from './transactions';

export const dashboardQuerySchema = z.object({
  /** Mês `YYYY-MM` (padrão: o corrente). */
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use o formato AAAA-MM')
    .optional(),
});

const flowSchema = z.object({ settled: z.int(), planned: z.int() });

/** Fatura em aberto vencida ou a vencer nos próximos 7 dias (linha virtual no Início). */
export const upcomingInvoiceSchema = z.object({
  cardId: z.uuid(),
  cardName: z.string(),
  referenceMonth: z.string(),
  dueDate: isoDateSchema,
  closingDate: isoDateSchema,
  status: z.enum(INVOICE_STATUSES),
  amount: z.int(),
});
export type UpcomingInvoice = z.infer<typeof upcomingInvoiceSchema>;

/** Resposta de `GET /api/spaces/:spaceId/dashboard`. */
export const dashboardSchema = z.object({
  today: isoDateSchema,
  month: z.string(),
  /** Saldo atual somado das contas ativas marcadas para somar nos totais. */
  balance: z.int(),
  /** Saldo previsto no último dia do mês (mesma conta do Planejamento, RN 7 / ADR-021). */
  forecastBalance: z.int(),
  forecastDate: isoDateSchema,
  /** A pagar no mês: despesas fixas, dívidas, outras previstas e faturas a vencer. */
  toPay: z.int(),
  /** Receitas e despesas do mês (sem transferências e ajustes). */
  income: flowSchema,
  expense: flowSchema,
  /** Previstos de conta vencidos e dos próximos 7 dias (até 10), por data. */
  upcoming: z.array(transactionSchema),
  /** Faturas não pagas vencidas ou vencendo nos próximos 7 dias, por vencimento. */
  upcomingInvoices: z.array(upcomingInvoiceSchema),
  overdueCount: z.int(),
  hasAccounts: z.boolean(),
  /** Algum extrato ou fatura já foi importado no espaço (primeiros passos). */
  hasImports: z.boolean(),
});
export type Dashboard = z.infer<typeof dashboardSchema>;
