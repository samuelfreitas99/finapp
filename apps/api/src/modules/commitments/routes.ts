import { addYearMonths, endOfMonth, isPastDue, yearMonthOf } from '@finapp/core';
import {
  commitmentsQuerySchema,
  type CommitmentItem,
  type CommitmentsResponse,
} from '@finapp/shared';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { accounts, categories, creditCards, debtInstallments, transactions } from '../../db/schema';
import { badRequest } from '../../http/errors';
import { cardLedger } from '../cards/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';

/**
 * Compromissos a pagar agrupados por mês (14.2): agrega faturas (com parcelas dentro),
 * carnês/boletos, parcelas de dívida e despesas fixas/previstas, sem tabela nova.
 */
export function commitmentRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  app.get('/commitments', async (request): Promise<CommitmentsResponse> => {
    const spaceId = spaceIdOf(request);
    const query = commitmentsQuerySchema.parse(request.query);
    const t = today();
    const currentMonth = yearMonthOf(t);
    const from = query.from ?? addYearMonths(currentMonth, -1);
    const to = query.to ?? addYearMonths(currentMonth, 3);
    if (from > to) throw badRequest('invalid_range', 'O mês inicial é depois do final.');

    const fromDate = `${from}-01`;
    const toDate = endOfMonth(`${to}-01`);

    const [accountRows, cardRows, txRows] = await Promise.all([
      db
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt))),
      db
        .select()
        .from(creditCards)
        .where(and(eq(creditCards.spaceId, spaceId), isNull(creditCards.deletedAt))),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          amount: transactions.amount,
          status: transactions.status,
          description: transactions.description,
          accountId: transactions.accountId,
          recurrenceId: transactions.recurrenceId,
          installmentPlanId: transactions.installmentPlanId,
          debtInstallmentId: transactions.debtInstallmentId,
        })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.type, 'expense'),
            isNotNull(transactions.accountId),
            isNull(transactions.invoiceId),
            or(
              isNull(categories.id),
              eq(categories.isSystem, false),
              isNotNull(transactions.debtInstallmentId),
            ),
            or(
              and(gte(transactions.date, fromDate), lte(transactions.date, toDate)),
              and(eq(transactions.status, 'planned'), lt(transactions.date, t)),
            ),
          ),
        )
        .orderBy(asc(transactions.date), asc(transactions.id)),
    ]);

    const accountName = new Map(accountRows.map((a) => [a.id, a.name]));
    const debtInstIds = [
      ...new Set(txRows.map((r) => r.debtInstallmentId).filter((id): id is string => Boolean(id))),
    ];
    const debtRows = debtInstIds.length
      ? await db
          .select({ id: debtInstallments.id, debtId: debtInstallments.debtId })
          .from(debtInstallments)
          .where(inArray(debtInstallments.id, debtInstIds))
      : [];
    const debtByInst = new Map(debtRows.map((d) => [d.id, d.debtId]));

    const items: CommitmentItem[] = [];

    // 1) Faturas dos cartões (com parcelas de parcelamentos dentro).
    const invoiceIdsToLoad: string[] = [];
    const pendingInvoices: {
      invoiceId: string | null;
      item: CommitmentItem;
    }[] = [];

    for (const card of cardRows) {
      const ledger = await cardLedger(db, card, t, { to });
      for (const row of ledger.rows) {
        if (row.total <= 0 && row.remaining <= 0) continue;
        const inRange = row.referenceMonth >= from && row.referenceMonth <= to;
        const isLate = row.remaining > 0 && isPastDue(row.dueDate, t);
        if (!inRange && !isLate) continue;
        const status = row.remaining <= 0 ? 'paid' : isLate ? 'overdue' : 'upcoming';
        const invId = row.invoice?.id ?? null;
        if (invId) invoiceIdsToLoad.push(invId);
        pendingInvoices.push({
          invoiceId: invId,
          item: {
            id: `inv-${card.id}-${row.referenceMonth}`,
            kind: 'invoice',
            status,
            month: row.referenceMonth,
            date: row.dueDate,
            description: `Fatura ${card.name}`,
            amount: row.total,
            remaining: Math.max(0, row.remaining),
            thirdPartyAmount: row.thirdPartyAmount,
            accountId: card.paymentAccountId,
            accountName: card.paymentAccountId
              ? (accountName.get(card.paymentAccountId) ?? null)
              : null,
            cardId: card.id,
            cardName: card.name,
            transactionId: null,
            debtId: null,
            installmentPlanId: null,
            invoiceMonth: row.referenceMonth,
            installments: [],
          },
        });
      }
    }

    if (invoiceIdsToLoad.length > 0) {
      const instRows = await db
        .select({
          invoiceId: transactions.invoiceId,
          planId: transactions.installmentPlanId,
          description: transactions.description,
          amount: transactions.amount,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            inArray(transactions.invoiceId, invoiceIdsToLoad),
            isNotNull(transactions.installmentPlanId),
            isNull(transactions.deletedAt),
          ),
        )
        .orderBy(asc(transactions.description));
      const byInv = new Map<
        string,
        { planId: string | null; description: string; amount: number }[]
      >();
      for (const r of instRows) {
        if (!r.invoiceId) continue;
        const list = byInv.get(r.invoiceId) ?? [];
        list.push({ planId: r.planId, description: r.description, amount: r.amount });
        byInv.set(r.invoiceId, list);
      }
      for (const entry of pendingInvoices) {
        if (entry.invoiceId) {
          entry.item.installments = byInv.get(entry.invoiceId) ?? [];
        }
      }
    }
    for (const entry of pendingInvoices) items.push(entry.item);

    // 2) Compromissos de conta (carnês, parcelas de dívida, fixas e despesas previstas/efetivadas).
    for (const r of txRows) {
      const kind = r.debtInstallmentId
        ? 'debt'
        : r.installmentPlanId
          ? 'installment'
          : r.recurrenceId
            ? 'recurrence'
            : 'other';
      const status =
        r.status === 'settled' ? 'paid' : isPastDue(r.date, t) ? 'overdue' : 'upcoming';
      items.push({
        id: r.id,
        kind,
        status,
        month: yearMonthOf(r.date),
        date: r.date,
        description: r.description,
        amount: r.amount,
        remaining: r.status === 'settled' ? 0 : r.amount,
        thirdPartyAmount: 0,
        accountId: r.accountId,
        accountName: r.accountId ? (accountName.get(r.accountId) ?? null) : null,
        cardId: null,
        cardName: null,
        transactionId: r.id,
        debtId: r.debtInstallmentId ? (debtByInst.get(r.debtInstallmentId) ?? null) : null,
        installmentPlanId: r.installmentPlanId,
        invoiceMonth: null,
        installments: [],
      });
    }

    items.sort(
      (a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description),
    );

    const overdue = items.filter((i) => i.status === 'overdue');
    const byMonth = new Map<string, CommitmentItem[]>();
    for (const item of items) {
      if (item.month < from || item.month > to) continue;
      const list = byMonth.get(item.month) ?? [];
      list.push(item);
      byMonth.set(item.month, list);
    }
    const months = [...byMonth.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, list]) => {
        const total = list.reduce((s, i) => s + i.amount, 0);
        const remaining = list.reduce((s, i) => s + i.remaining, 0);
        return {
          month,
          total,
          remaining,
          paid: Math.max(0, total - remaining),
          items: list,
        };
      });

    return { today: t, from, to, overdue, months };
  });
}
