import { z } from 'zod';
import { queryBooleanSchema } from './common';

export const projectionQuerySchema = z.object({
  months: z.coerce.number().int().min(1).max(36).default(12),
  /** Incluir estimativa de gasto médio à vista nos cartões em meses futuros sem fatura fechada (14.3). */
  includeCardAverage: queryBooleanSchema,
  /** Cenário pessimista para imóvel na planta usando o prazo máximo do contrato (14.3). */
  propertyWorstCase: queryBooleanSchema,
});

export const projectionMonthQuerySchema = z.object({
  includeCardAverage: queryBooleanSchema,
  propertyWorstCase: queryBooleanSchema,
});

export const projectionMonthSchema = z.object({
  month: z.string(),
  openingBalance: z.int(),
  income: z.int(),
  fixedExpenses: z.int(),
  invoices: z.int(),
  /** Parcelas pagas por conta (carnês e, na Fase 5, dívidas). */
  debts: z.int(),
  otherExpenses: z.int(),
  /** Faturas + parcelas + fixas. */
  committed: z.int(),
  /** Receitas − comprometido. */
  free: z.int(),
  /** Parcela das saídas do 1º mês que já venceu e não foi confirmada (0 nos demais). */
  overdue: z.int(),
  closingBalance: z.int(),
  negative: z.boolean(),
});
export type ProjectionMonthDto = z.infer<typeof projectionMonthSchema>;

/** Resposta de `GET /api/spaces/:spaceId/projection?months=12`. @see RN 7 */
export const projectionSchema = z.object({
  today: z.string(),
  startingBalance: z.int(),
  months: z.array(projectionMonthSchema),
  /** Média mensal de gastos à vista nos cartões (usada quando `includeCardAverage=true`, 14.3). */
  cardAverageMonthly: z.int(),
  /** True quando existe imóvel na planta não entregue com prazo de contrato posterior à previsão (14.3). */
  hasPropertyWorstCase: z.boolean(),
});
export type Projection = z.infer<typeof projectionSchema>;

export const projectionMonthParamsSchema = z.object({
  spaceId: z.uuid(),
  ym: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'use o formato AAAA-MM'),
});

export const projectionMonthItemSchema = z.object({
  id: z.string(),
  date: z.string(),
  description: z.string(),
  amount: z.int(),
  kind: z.enum(['income', 'fixed_expense', 'invoice', 'debt', 'other_expense']),
  overdue: z.boolean(),
  estimated: z.boolean().optional(),
  transactionId: z.uuid().nullable(),
  debtId: z.uuid().nullable(),
  installmentPlanId: z.uuid().nullable(),
  cardId: z.uuid().nullable(),
  invoiceMonth: z.string().nullable(),
});
export type ProjectionMonthItem = z.infer<typeof projectionMonthItemSchema>;

/** Resposta de `GET /api/spaces/:spaceId/projection/month/:ym`. */
export const projectionMonthDetailSchema = z.object({
  month: z.string(),
  items: z.array(projectionMonthItemSchema),
});
export type ProjectionMonthDetail = z.infer<typeof projectionMonthDetailSchema>;
