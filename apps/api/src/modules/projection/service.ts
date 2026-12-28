import {
  classifyPlannedTransfer,
  yearMonthOf,
  type Cents,
  type ISODate,
  type ProjectionEntry,
  type TransferLegLike,
} from '@finapp/core';
import type { UpcomingInvoice } from '@finapp/shared';
import { and, eq, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { accounts, creditCards, transactions } from '../../db/schema';
import { balancesFor } from '../accounts/service';
import { cardLedger } from '../cards/service';

export interface CollectedProjection {
  /** Saldo atual somado das contas ativas que entram nos totais. */
  startingBalance: Cents;
  /** Entradas previstas (contas incluídas nos totais + faturas a pagar) até `until`. */
  entries: ProjectionEntry[];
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

  const entries: ProjectionEntry[] = [];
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
          transferId: transactions.transferId,
          accountId: transactions.accountId,
          type: transactions.type,
          date: transactions.date,
          amount: transactions.amount,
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
    for (const p of planned) {
      entries.push({
        date: p.date,
        amount: p.amount,
        kind:
          p.type === 'income'
            ? 'income'
            : p.recurrenceId
              ? 'fixed_expense'
              : p.installmentPlanId || p.debtInstallmentId
                ? 'debt'
                : 'other_expense',
      });
    }
    const byTransfer = new Map<string, TransferLegLike[]>();
    for (const leg of plannedTransfers) {
      if (!leg.transferId || (leg.type !== 'transfer_in' && leg.type !== 'transfer_out')) continue;
      const list = byTransfer.get(leg.transferId) ?? [];
      list.push({
        accountId: leg.accountId,
        type: leg.type,
        date: leg.date,
        amount: leg.amount,
      });
      byTransfer.set(leg.transferId, list);
    }
    for (const legs of byTransfer.values()) {
      const entry = classifyPlannedTransfer(legs, includedIds);
      if (entry) entries.push(entry);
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
        entries.push({ date: row.dueDate, amount: row.remaining, kind: 'invoice' });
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

  return { startingBalance, entries, unpaidInvoices };
}
