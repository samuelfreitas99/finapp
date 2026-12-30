import { PAYMENT_METHODS, TRANSACTION_STATUSES, TRANSACTION_TYPES } from '@finapp/shared';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { createdAt, deletedAt, id, inList, updatedAt } from './_helpers';
import { users } from './auth';
import { creditCards, installmentPlans, invoicePayments, invoices } from './cards';
import { debtInstallments } from './debts';
import { recurrences } from './recurrences';
import { accounts, categories, contacts, tags } from './registry';
import { spaces } from './spaces';

/**
 * Lançamentos (receitas, despesas, transferências, ajustes). Valor positivo em centavos e
 * o tipo define o sentido; o ajuste guarda a diferença com sinal (ADR-013). Fica numa conta **ou** numa fatura (cartão).
 * As colunas que apontam para tabelas de fases futuras (recorrências, dívidas, racha)
 * ganham chave estrangeira na migração de cada fase; cartões, faturas e parcelamentos
 * já têm (migração 0003), recorrências (0004) e parcelas de dívida (0005).
 * @see RN 1, docs/modelo-de-dados.md
 */
export const transactions = pgTable(
  'transactions',
  {
    id: id(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    type: text('type', { enum: TRANSACTION_TYPES }).notNull(),
    status: text('status', { enum: TRANSACTION_STATUSES }).notNull(),
    amount: bigint('amount', { mode: 'number' }).notNull(),
    date: date('date', { mode: 'string' }).notNull(),
    description: text('description').notNull(),
    notes: text('notes'),
    categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
    accountId: uuid('account_id').references(() => accounts.id),
    invoiceId: uuid('invoice_id').references((): AnyPgColumn => invoices.id),
    cardId: uuid('card_id').references((): AnyPgColumn => creditCards.id),
    paymentMethod: text('payment_method', { enum: PAYMENT_METHODS }),
    pixCounterparty: text('pix_counterparty'),
    contactId: uuid('contact_id').references(() => contacts.id, { onDelete: 'set null' }),
    /** Liga as duas pontas de uma transferência. */
    transferId: uuid('transfer_id'),
    installmentPlanId: uuid('installment_plan_id').references(
      (): AnyPgColumn => installmentPlans.id,
    ),
    installmentNumber: integer('installment_number'),
    /** Parcela antecipada para a fatura aberta (RN 5.5). */
    anticipated: boolean('anticipated').notNull().default(false),
    recurrenceId: uuid('recurrence_id').references((): AnyPgColumn => recurrences.id),
    /**
     * Identidade da ocorrência na recorrência (`YYYY-MM#parte` ou a data, no semanal).
     * Única por recorrência mesmo depois de excluída: o job não recria o que o usuário apagou.
     */
    recurrenceKey: text('recurrence_key'),
    /** Chave de deduplicação de lançamentos importados de extrato (OFX/CSV). */
    importKey: text('import_key'),
    /** Ocorrência editada individualmente: o job de recorrência não sobrescreve. */
    detached: boolean('detached').notNull().default(false),
    debtInstallmentId: uuid('debt_installment_id').references(
      (): AnyPgColumn => debtInstallments.id,
    ),
    invoicePaymentId: uuid('invoice_payment_id').references((): AnyPgColumn => invoicePayments.id),
    /** Despesa original abatida quando este lançamento é um reembolso (Fase 15.3). */
    reimbursesTransactionId: uuid('reimburses_transaction_id').references(
      (): AnyPgColumn => transactions.id,
      { onDelete: 'set null' },
    ),
    /** Liga entrada e saída correspondentes de valores de terceiros em trânsito (Fase 15.3). */
    linkedTransactionId: uuid('linked_transaction_id').references(
      (): AnyPgColumn => transactions.id,
      { onDelete: 'set null' },
    ),
    splitId: uuid('split_id'),
    /** Valor estimado (conta variável), confirmado com o valor real depois. */
    estimated: boolean('estimated').notNull().default(false),
    reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('transactions_space_date_idx').on(t.spaceId, t.date),
    index('transactions_space_planned_date_idx')
      .on(t.spaceId, t.date)
      .where(sql`${t.deletedAt} is null and ${t.status} = 'planned'`),
    index('transactions_space_deleted_idx').on(t.spaceId, t.deletedAt),
    index('transactions_account_idx').on(t.accountId),
    index('transactions_category_idx').on(t.categoryId),
    index('transactions_invoice_idx').on(t.invoiceId),
    index('transactions_invoice_payment_idx')
      .on(t.invoicePaymentId)
      .where(sql`${t.invoicePaymentId} is not null`),
    index('transactions_transfer_idx').on(t.transferId),
    index('transactions_card_idx').on(t.cardId),
    uniqueIndex('transactions_recurrence_key_uq').on(t.recurrenceId, t.recurrenceKey),
    // Vale também para lançamentos excluídos: o que foi apagado não volta a ser importado.
    uniqueIndex('transactions_import_key_uq').on(t.accountId, t.importKey),
    // Fatura de cartão importada: o mesmo FITID pode repetir em faturas diferentes (parcelas e estornos).
    uniqueIndex('transactions_card_import_key_uq').on(t.invoiceId, t.importKey),
    index('transactions_installment_plan_idx').on(t.installmentPlanId),
    index('transactions_debt_installment_idx').on(t.debtInstallmentId),
    index('transactions_reimburses_idx').on(t.reimbursesTransactionId),
    index('transactions_linked_idx').on(t.linkedTransactionId),
    check(
      'transactions_installment_check',
      sql`(${t.installmentPlanId} is null) = (${t.installmentNumber} is null)`,
    ),
    check('transactions_type_check', inList(t.type, TRANSACTION_TYPES)),
    check('transactions_status_check', inList(t.status, TRANSACTION_STATUSES)),
    check(
      'transactions_payment_method_check',
      sql`${t.paymentMethod} is null or ${inList(t.paymentMethod, PAYMENT_METHODS)}`,
    ),
    // Valor positivo; só o ajuste tem sinal (a diferença para o saldo real). ADR-013.
    check(
      'transactions_amount_check',
      sql`${t.amount} > 0 or (${t.type} = 'adjustment' and ${t.amount} <> 0)`,
    ),
    check(
      'transactions_account_xor_invoice',
      sql`(${t.accountId} is null) <> (${t.invoiceId} is null)`,
    ),
  ],
);

export const transactionTags = pgTable(
  'transaction_tags',
  {
    transactionId: uuid('transaction_id')
      .notNull()
      .references(() => transactions.id, { onDelete: 'cascade' }),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.transactionId, t.tagId] }),
    index('transaction_tags_tag_idx').on(t.tagId),
  ],
);
