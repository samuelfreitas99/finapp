import {
  addDays,
  classifyPlannedTransfer,
  coverageGaps,
  yearMonthOf,
  type Cents,
  type CoverageGap,
  type CoveragePlannedItem,
  type ISODate,
  type ProjectionEntry,
  type TransferLegLike,
} from '@finapp/core';
import type { UpcomingInvoice } from '@finapp/shared';
import { and, eq, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { accounts, creditCards, debtInstallments, transactions } from '../../db/schema';
import { balancesFor } from '../accounts/service';
import { cardLedger } from '../cards/service';

export interface DetailedProjectionEntry extends ProjectionEntry {
  id: string;
  description: string;
  transactionId: string | null;
  debtId: string | null;
  installmentPlanId: string | null;
  cardId: string | null;
  invoiceMonth: string | null;
}

export interface CollectedProjection {
  /** Saldo atual somado das contas ativas que entram nos totais. */
  startingBalance: Cents;
  /** Entradas previstas (contas incluídas nos totais + faturas a pagar) até `until`. */
  entries: ProjectionEntry[];
  /** Mesmas entradas com metadados para detalhamento e navegação (`GET /projection/month/:ym`). */
  detailed: DetailedProjectionEntry[];
  /** Faturas com restante > 0 e vencimento até `until`. */
  unpaidInvoices: UpcomingInvoice[];
}

/**
 * Coleta única para Planejamento e Início (RN 7, ADR-021): saldo atual das contas que
 * somam nos totais, lançamentos previstos dessas contas, transferências previstas que
 * cruzam o limite de `include_in_totals` e restante de cada fatura com vencimento até `until`.
 */
export async function collectProjectionEntries(
  db: Db,
  spaceId: string,
  today: ISODate,
  until: ISODate,
): Promise<CollectedProjection> {
  const lastMonth = yearMonthOf(until);
  const accountRows = await db
    .select()
    .from(accounts)
    .where(
      and(
        eq(accounts.spaceId, spaceId),
        isNull(accounts.deletedAt),
        isNull(accounts.archivedAt),
        eq(accounts.includeInTotals, true),
      ),
    );
  const balances = await balancesFor(db, spaceId, accountRows, today, today);
  const startingBalance = [...balances.values()].reduce((s, b) => s + b.current, 0);
  const includedIds = new Set(accountRows.map((a) => a.id));

  const detailed: DetailedProjectionEntry[] = [];
  if (accountRows.length) {
    const [planned, plannedTransfers] = await Promise.all([
      db
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'planned'),
            inArray(
              transactions.accountId,
              accountRows.map((a) => a.id),
            ),
            inArray(transactions.type, ['income', 'expense']),
            lte(transactions.date, until),
          ),
        ),
      db
        .select({
          id: transactions.id,
          transferId: transactions.transferId,
          accountId: transactions.accountId,
          type: transactions.type,
          date: transactions.date,
          amount: transactions.amount,
          description: transactions.description,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'planned'),
            isNotNull(transactions.transferId),
            inArray(transactions.type, ['transfer_in', 'transfer_out']),
            lte(transactions.date, until),
          ),
        ),
    ]);
    const debtInstIds = [
      ...new Set(planned.map((p) => p.debtInstallmentId).filter((id): id is string => Boolean(id))),
    ];
    const debtRows = debtInstIds.length
      ? await db
          .select({ id: debtInstallments.id, debtId: debtInstallments.debtId })
          .from(debtInstallments)
          .where(inArray(debtInstallments.id, debtInstIds))
      : [];
    const debtByInst = new Map(debtRows.map((d) => [d.id, d.debtId]));

    for (const p of planned) {
      detailed.push({
        id: p.id,
        date: p.date,
        amount: p.amount,
        description: p.description,
        kind:
          p.type === 'income'
            ? 'income'
            : p.recurrenceId
              ? 'fixed_expense'
              : p.installmentPlanId || p.debtInstallmentId
                ? 'debt'
                : 'other_expense',
        transactionId: p.id,
        debtId: p.debtInstallmentId ? (debtByInst.get(p.debtInstallmentId) ?? null) : null,
        installmentPlanId: p.installmentPlanId,
        cardId: null,
        invoiceMonth: null,
      });
    }
    type TransferLegRow = TransferLegLike & { id: string; description: string };
    const byTransfer = new Map<string, TransferLegRow[]>();
    for (const leg of plannedTransfers) {
      if (!leg.transferId || (leg.type !== 'transfer_in' && leg.type !== 'transfer_out')) continue;
      const list = byTransfer.get(leg.transferId) ?? [];
      list.push({
        id: leg.id,
        accountId: leg.accountId,
        type: leg.type,
        date: leg.date,
        amount: leg.amount,
        description: leg.description,
      });
      byTransfer.set(leg.transferId, list);
    }
    for (const [transferId, legs] of byTransfer) {
      const entry = classifyPlannedTransfer(legs, includedIds);
      if (!entry) continue;
      const leg = legs.find((l) =>
        entry.kind === 'other_expense' ? l.type === 'transfer_out' : l.type === 'transfer_in',
      );
      detailed.push({
        ...entry,
        id: `transfer-${transferId}`,
        description: leg?.description ?? 'Transferência',
        transactionId: leg?.id ?? null,
        debtId: null,
        installmentPlanId: null,
        cardId: null,
        invoiceMonth: null,
      });
    }
  }

  const cards = await db
    .select()
    .from(creditCards)
    .where(and(eq(creditCards.spaceId, spaceId), isNull(creditCards.deletedAt)));
  const unpaidInvoices: UpcomingInvoice[] = [];
  for (const card of cards) {
    const ledger = await cardLedger(db, card, today, { to: lastMonth });
    for (const row of ledger.rows) {
      if (row.remaining > 0 && row.dueDate <= until) {
        detailed.push({
          id: `inv-${card.id}-${row.referenceMonth}`,
          date: row.dueDate,
          amount: row.remaining,
          kind: 'invoice',
          description: `Fatura ${card.name}`,
          transactionId: null,
          debtId: null,
          installmentPlanId: null,
          cardId: card.id,
          invoiceMonth: row.referenceMonth,
        });
        unpaidInvoices.push({
          cardId: card.id,
          cardName: card.name,
          referenceMonth: row.referenceMonth,
          dueDate: row.dueDate,
          closingDate: row.closingDate,
          status: row.status,
          amount: row.remaining,
        });
      }
    }
  }

  const entries: ProjectionEntry[] = detailed.map(({ date, amount, kind }) => ({
    date,
    amount,
    kind,
  }));
  return { startingBalance, entries, detailed, unpaidInvoices };
}

/**
 * Cobertura de débitos para todas as contas ativas do espaço (13.3): verifica previstos
 * (despesas, receitas, transferências programadas) e faturas em aberto ligadas à conta de
 * pagamento do cartão. Usada pelo Início e pelo job de alertas.
 */
export async function collectCoverageGaps(
  db: Db,
  spaceId: string,
  today: ISODate,
  horizonDays = 10,
): Promise<CoverageGap[]> {
  const limitDate = addDays(today, horizonDays);
  const activeAccounts = await db
    .select()
    .from(accounts)
    .where(
      and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
    );
  if (activeAccounts.length === 0) return [];
  const accountIds = activeAccounts.map((a) => a.id);
  const [balances, plannedRows, cards] = await Promise.all([
    balancesFor(db, spaceId, activeAccounts, today, today),
    db
      .select({
        accountId: transactions.accountId,
        type: transactions.type,
        date: transactions.date,
        amount: transactions.amount,
        description: transactions.description,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(transactions.status, 'planned'),
          inArray(transactions.accountId, accountIds),
          inArray(transactions.type, ['income', 'expense', 'transfer_in', 'transfer_out']),
          lte(transactions.date, limitDate),
        ),
      ),
    db
      .select()
      .from(creditCards)
      .where(
        and(
          eq(creditCards.spaceId, spaceId),
          isNull(creditCards.deletedAt),
          isNull(creditCards.archivedAt),
          isNotNull(creditCards.paymentAccountId),
        ),
      ),
  ]);

  const planned: CoveragePlannedItem[] = [];
  for (const p of plannedRows) {
    if (!p.accountId) continue;
    const signed = p.type === 'income' || p.type === 'transfer_in' ? p.amount : -p.amount;
    planned.push({
      accountId: p.accountId,
      date: p.date,
      amount: signed,
      description: p.description,
    });
  }

  const lastMonth = yearMonthOf(limitDate);
  const activeIdSet = new Set(accountIds);
  for (const card of cards) {
    if (!card.paymentAccountId || !activeIdSet.has(card.paymentAccountId)) continue;
    const ledger = await cardLedger(db, card, today, { to: lastMonth });
    for (const row of ledger.rows) {
      if (row.remaining > 0 && row.dueDate <= limitDate) {
        planned.push({
          accountId: card.paymentAccountId,
          date: row.dueDate,
          amount: -row.remaining,
          description: `Fatura ${card.name}`,
        });
      }
    }
  }

  return coverageGaps(
    activeAccounts.map((a) => ({
      id: a.id,
      name: a.name,
      balance: balances.get(a.id)?.current ?? 0,
      passThrough: a.passThrough,
      parentAccountId: a.parentAccountId,
    })),
    planned,
    { today, horizonDays },
  );
}
