import { z } from 'zod';
import { ACCOUNT_TYPES } from '../enums';
import { centsSchema, colorSchema, isoDateSchema, nameSchema, queryBooleanSchema } from './common';

/** Corpo de `POST /api/spaces/:spaceId/accounts`. */
export const createAccountBodySchema = z.object({
  name: nameSchema,
  type: z.enum(ACCOUNT_TYPES),
  /** Saldo na data inicial (pode ser negativo, ex.: cheque especial). */
  initialBalance: centsSchema.default(0),
  /** Data do saldo inicial; lançamentos antes dela não são aceitos. */
  initialDate: isoDateSchema,
  color: colorSchema.nullish(),
  icon: z.string().trim().min(1).max(50).nullish(),
  includeInTotals: z.boolean().default(true),
  /** No espaço compartilhado: membro dono da conta. */
  ownerUserId: z.uuid().nullish(),
  /** Código COMPE do banco (ex.: "0260" Nubank) para reconhecer transferências no extrato. */
  bankCode: z.string().trim().max(10).nullish(),
  /** Trecho da agência/conta (ex.: últimos dígitos) para casar com o extrato. */
  accountHint: z.string().trim().max(40).nullish(),
  /** Conta-mãe quando esta conta é uma caixinha/cofrinho dentro dela (13.1). */
  parentAccountId: z.uuid().nullish(),
  /** Conta de passagem (ex.: Caixa para juros de obra): destaca avisos de cobertura (13.3). */
  passThrough: z.boolean().default(false),
  /** Dinheiro guardado/reserva (ex.: emergência, rendimento). Se omitido, deduzido do tipo/caixinha. */
  isReserve: z.boolean().optional(),
});
export type CreateAccountBody = z.infer<typeof createAccountBodySchema>;

/** Corpo de `PATCH /api/spaces/:spaceId/accounts/:id`. `archived` arquiva/desarquiva. */
export const updateAccountBodySchema = z
  .object({
    name: nameSchema,
    type: z.enum(ACCOUNT_TYPES),
    initialBalance: centsSchema,
    initialDate: isoDateSchema,
    color: colorSchema.nullable(),
    icon: z.string().trim().min(1).max(50).nullable(),
    includeInTotals: z.boolean(),
    ownerUserId: z.uuid().nullable(),
    bankCode: z.string().trim().max(10).nullable(),
    accountHint: z.string().trim().max(40).nullable(),
    parentAccountId: z.uuid().nullable(),
    passThrough: z.boolean(),
    isReserve: z.boolean(),
    archived: z.boolean(),
  })
  .partial();
export type UpdateAccountBody = z.infer<typeof updateAccountBodySchema>;

export const listAccountsQuerySchema = z.object({
  includeArchived: queryBooleanSchema,
  /** Data do saldo previsto (padrão: último dia do mês corrente). */
  forecastDate: isoDateSchema.optional(),
});

export const accountBalanceQuerySchema = z.object({ date: isoDateSchema.optional() });

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(ACCOUNT_TYPES),
  initialBalance: z.int(),
  initialDate: isoDateSchema,
  color: z.string().nullable(),
  icon: z.string().nullable(),
  includeInTotals: z.boolean(),
  ownerUserId: z.uuid().nullable(),
  bankCode: z.string().nullable(),
  accountHint: z.string().nullable(),
  lastReconciledAt: isoDateSchema.nullable(),
  lastReconciledBalance: z.int().nullable(),
  parentAccountId: z.uuid().nullable(),
  passThrough: z.boolean(),
  isReserve: z.boolean(),
  archived: z.boolean(),
  /** Saldo atual disponível (próprio da conta, efetivados até hoje). */
  balance: z.int(),
  /** Soma dos saldos das caixinhas (filhas ativas) desta conta; 0 para caixinhas. */
  reservedBalance: z.int(),
  /** Saldo próprio + caixinhas (`balance + reservedBalance`). */
  totalBalance: z.int(),
  /** Saldo previsto em `forecastDate`. */
  forecastBalance: z.int(),
  forecastDate: isoDateSchema,
});
export type Account = z.infer<typeof accountSchema>;

/** Resposta de `GET /accounts/:id/balance?date=`. */
export const accountBalanceSchema = z.object({
  accountId: z.uuid(),
  today: isoDateSchema,
  current: z.int(),
  date: isoDateSchema,
  forecast: z.int(),
});
export type AccountBalanceResponse = z.infer<typeof accountBalanceSchema>;
