import {
  addDays,
  addYearMonths,
  applyPropertyWorstCase,
  averageSpotCardSpend,
  classifyPlannedTransfer,
  coverageGaps,
  invoiceDates,
  yearMonthOf,
  type Cents,
  type CoverageGap,
  type CoveragePlannedItem,
  type ISODate,
  type ProjectionEntry,
  type PropertyWorstCaseDebt,
  type TransferLegLike,
} from '@finapp/core';
import type { UpcomingInvoice } from '@finapp/shared';
import { and, eq, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  accounts,
  categories,
  creditCards,
  debtInstallments,
  debtPhases,
  debts,
  invoices,
  transactions,
} from '../../db/schema';
import { balancesFor } from '../accounts/service';
import { cardConfig, cardLedger } from '../cards/service';

export interface DetailedProjectionEntry extends ProjectionEntry {
  id: string;
  description: string;
  estimated?: boolean;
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
  /** Média mensal de compras à vista nos cartões (últimos 3 meses). */
  cardAverageMonthly: Cents;
  /** Existe imóvel na planta ativo com `completionDeadline > completionDate`. */
  hasPropertyWorstCase: boolean;
}

export interface CollectProjectionOptions {
  includeCardAverage?: boolean;
  propertyWorstCase?: boolean;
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
  opts: CollectProjectionOptions = {},
): Promise<CollectedProjection> {
  const currentMonth = yearMonthOf(today);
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
  const closedMonthsByCard = new Map<string, Set<string>>();
  for (const card of cards) {
    const ledger = await cardLedger(db, card, today, { to: lastMonth });
    const closedSet = new Set<string>();
    for (const row of ledger.rows) {
      if (row.status !== 'open') closedSet.add(row.referenceMonth);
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
    closedMonthsByCard.set(card.id, closedSet);
  }

  // Média das compras à vista nos últimos 3 meses por cartão ativo (14.3).
  const activeCards = cards.filter((c) => c.archivedAt === null);
  let cardAverageMonthly = 0;
  if (activeCards.length > 0) {
    const avgFrom = addYearMonths(currentMonth, -3);
    const avgTo = addYearMonths(currentMonth, -1);
    const spotRows = await db
      .select({
        cardId: transactions.cardId,
        month: invoices.referenceMonth,
        total: sql<string>`sum(case when ${transactions.type} = 'expense' then ${transactions.amount} else -${transactions.amount} end)`,
      })
      .from(transactions)
      .innerJoin(invoices, eq(invoices.id, transactions.invoiceId))
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(transactions.status, 'settled'),
          inArray(
            transactions.cardId,
            activeCards.map((c) => c.id),
          ),
          isNull(transactions.installmentPlanId),
          isNull(transactions.recurrenceId),
          isNull(transactions.debtInstallmentId),
          sql`(${categories.id} is null or ${categories.isSystem} = false)`,
          sql`${invoices.referenceMonth} between ${avgFrom} and ${avgTo}`,
        ),
      )
      .groupBy(transactions.cardId, invoices.referenceMonth);

    const byCard = new Map<string, number[]>();
    for (const r of spotRows) {
      if (!r.cardId) continue;
      const list = byCard.get(r.cardId) ?? [];
      list.push(Math.max(0, Number(r.total)));
      byCard.set(r.cardId, list);
    }

    for (const card of activeCards) {
      const avg = averageSpotCardSpend(byCard.get(card.id) ?? []);
      if (avg <= 0) continue;
      cardAverageMonthly += avg;
      if (!opts.includeCardAverage) continue;
      const closedSet = closedMonthsByCard.get(card.id) ?? new Set<string>();
      // Aplica somente em meses futuros (após o mês atual) ainda sem fatura fechada.
      let m = addYearMonths(currentMonth, 1);
      while (m <= lastMonth) {
        if (!closedSet.has(m)) {
          const due = invoiceDates(cardConfig(card), m).dueDate;
          if (due <= until) {
            detailed.push({
              id: `card-avg-${card.id}-${m}`,
              date: due,
              amount: avg,
              kind: 'invoice',
              description: `Gasto médio estimado — ${card.name}`,
              estimated: true,
              transactionId: null,
              debtId: null,
              installmentPlanId: null,
              cardId: card.id,
              invoiceMonth: m,
            });
          }
        }
        m = addYearMonths(m, 1);
      }
    }
  }

  // Pior caso do imóvel na planta (prazo máximo do contrato, 14.3).
  const propertyDebts = await db
    .select()
    .from(debts)
    .where(
      and(
        eq(debts.spaceId, spaceId),
        eq(debts.kind, 'property'),
        eq(debts.status, 'active'),
        eq(debts.completionConfirmed, false),
        isNotNull(debts.completionDate),
        isNotNull(debts.completionDeadline),
        isNull(debts.deletedAt),
      ),
    );
  const eligibleProperties = propertyDebts.filter(
    (d) =>
      d.completionDate &&
      d.completionDeadline &&
      d.completionDeadline > d.completionDate &&
      (!d.paymentAccountId || includedIds.has(d.paymentAccountId)),
  );
  const hasPropertyWorstCase = eligibleProperties.length > 0;

  let finalDetailed = detailed;
  if (opts.propertyWorstCase && eligibleProperties.length > 0) {
    const propIds = eligibleProperties.map((d) => d.id);
    const [phaseRows, instRows] = await Promise.all([
      db
        .select()
        .from(debtPhases)
        .where(and(inArray(debtPhases.debtId, propIds), isNull(debtPhases.deletedAt))),
      db
        .select()
        .from(debtInstallments)
        .where(and(inArray(debtInstallments.debtId, propIds), isNull(debtInstallments.deletedAt))),
    ]);
    const specs: PropertyWorstCaseDebt[] = [];
    for (const prop of eligibleProperties) {
      const phases = phaseRows.filter((p) => p.debtId === prop.id);
      const prePhases = new Set(phases.filter((p) => p.endsAtCompletion).map((p) => p.id));
      const postPhases = new Set(phases.filter((p) => p.startsAfterCompletion).map((p) => p.id));
      const insts = instRows.filter((i) => i.debtId === prop.id);
      const preInsts = insts
        .filter((i) => prePhases.has(i.phaseId))
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      const lastPre = preInsts.at(-1);
      const postInstIds = insts
        .filter((i) => postPhases.has(i.phaseId) && i.status !== 'paid')
        .map((i) => i.id);
      const postTxRows = postInstIds.length
        ? await db
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.spaceId, spaceId),
                inArray(transactions.debtInstallmentId, postInstIds),
                eq(transactions.status, 'planned'),
                isNull(transactions.deletedAt),
              ),
            )
        : [];
      const postTxIds = postTxRows.map((r) => r.id);
      specs.push({
        debtId: prop.id,
        debtName: prop.name,
        completionDate: prop.completionDate as ISODate,
        completionDeadline: prop.completionDeadline as ISODate,
        preCompletionMonthlyAmount: lastPre?.amount ?? 0,
        preCompletionDueDay: lastPre ? Number(lastPre.dueDate.slice(8, 10)) : 10,
        postCompletionTxIds: postTxIds,
      });
    }
    finalDetailed = applyPropertyWorstCase(
      detailed,
      specs,
      until,
      ({ debtId, debtName, date, amount, month }) => ({
        id: `prop-wc-${debtId}-${month}`,
        date,
        amount,
        kind: 'debt',
        description: `${debtName} (pior caso — obra até o prazo do contrato)`,
        estimated: true,
        transactionId: null,
        debtId,
        installmentPlanId: null,
        cardId: null,
        invoiceMonth: null,
      }),
    );
  }

  const entries: ProjectionEntry[] = finalDetailed.map(({ date, amount, kind }) => ({
    date,
    amount,
    kind,
  }));
  return {
    startingBalance,
    entries,
    detailed: finalDetailed,
    unpaidInvoices,
    cardAverageMonthly,
    hasPropertyWorstCase,
  };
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
