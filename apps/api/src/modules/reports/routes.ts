import {
  addDays,
  addYearMonths,
  categoryBreakdown,
  evaluateMonthClose,
  netWorth,
  savingsRate,
  summarizeThirdParty,
  yearMonthOf,
  type NetWorthLine,
} from '@finapp/core';
import {
  byCategoryQuerySchema,
  monthCloseQuerySchema,
  monthlyQuerySchema,
  type ByCategoryReport,
  type MonthCloseReport,
  type MonthlyReport,
  type NetWorthReport,
  type ThirdPartySummary,
} from '@finapp/shared';
import { and, desc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import {
  accounts,
  categories,
  contacts,
  creditCards,
  debts,
  invoices,
  transactions,
} from '../../db/schema';
import { badRequest } from '../../http/errors';
import { balancesFor } from '../accounts/service';
import { budgetStatuses, NO_CATEGORY, totalsByMonth } from '../budgets/service';
import { cardLedger } from '../cards/service';
import { installmentsByDebtIds, summaryOf } from '../debts/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';

/** Relatórios: por categoria, mensal e patrimônio. Só lançamentos efetivados. */
export function reportRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  app.get('/reports/by-category', async (request): Promise<ByCategoryReport> => {
    const spaceId = spaceIdOf(request);
    const query = byCategoryQuerySchema.parse(request.query);
    const current = yearMonthOf(today());
    const from = query.from ?? query.to ?? current;
    const to = query.to ?? current;
    if (from > to) throw badRequest('invalid_range', 'O mês inicial é depois do final.');

    const byMonth = await totalsByMonth(db, spaceId, from, to, query.kind);
    const sums = new Map<string, number>();
    for (const month of byMonth.values()) {
      for (const [id, amount] of month) sums.set(id, (sums.get(id) ?? 0) + amount);
    }
    const ids = [...sums.keys()].filter((id) => id !== NO_CATEGORY);
    const cats = ids.length
      ? await db.select().from(categories).where(inArray(categories.id, ids))
      : [];
    const catOf = new Map(cats.map((c) => [c.id, c]));
    const breakdown = categoryBreakdown(
      [...sums].map(([id, amount]) => ({
        id,
        name: id === NO_CATEGORY ? 'Sem categoria' : (catOf.get(id)?.name ?? 'Categoria'),
        amount,
      })),
      9,
    );
    return {
      from,
      to,
      kind: query.kind,
      total: breakdown.total,
      items: breakdown.items.map((i) => ({
        ...i,
        color: catOf.get(i.id)?.color ?? null,
      })),
    };
  });

  app.get('/reports/monthly', async (request): Promise<MonthlyReport> => {
    const spaceId = spaceIdOf(request);
    const { months } = monthlyQuerySchema.parse(request.query);
    const to = yearMonthOf(today());
    const from = addYearMonths(to, -(months - 1));
    const [expenses, incomes] = await Promise.all([
      totalsByMonth(db, spaceId, from, to, 'expense'),
      totalsByMonth(db, spaceId, from, to, 'income'),
    ]);
    const sum = (m: Map<string, number> | undefined) =>
      m ? [...m.values()].reduce((s, v) => s + v, 0) : 0;
    const items = Array.from({ length: months }, (_, i) => {
      const month = addYearMonths(from, i);
      const income = sum(incomes.get(month));
      const expense = sum(expenses.get(month));
      return {
        month,
        income,
        expense,
        balance: income - expense,
        savingsRate: savingsRate(income, expense),
      };
    });
    const income = items.reduce((s, i) => s + i.income, 0);
    const expense = items.reduce((s, i) => s + i.expense, 0);
    return {
      items,
      totals: {
        income,
        expense,
        balance: income - expense,
        savingsRate: savingsRate(income, expense),
      },
    };
  });

  /**
   * Patrimônio hoje: saldos das contas (positivos), a receber de pessoas e imóveis já
   * entregues; menos faturas em aberto, contas negativas e dívidas (principal ainda não
   * amortizado).
   */
  app.get('/reports/net-worth', async (request): Promise<NetWorthReport> => {
    const spaceId = spaceIdOf(request);
    const t = today();
    const accountRows = await db
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
      );
    const balances = await balancesFor(db, spaceId, accountRows, t, t);
    let positive = 0;
    let negative = 0;
    for (const b of balances.values()) {
      if (b.current >= 0) positive += b.current;
      else negative += -b.current;
    }

    const cardRows = await db
      .select()
      .from(creditCards)
      .where(and(eq(creditCards.spaceId, spaceId), isNull(creditCards.deletedAt)));
    const ledgers = await Promise.all(cardRows.map((card) => cardLedger(db, card, t)));
    const invoicesOpen = ledgers.reduce(
      (total, ledger) => total + ledger.rows.reduce((s, r) => s + r.remaining, 0),
      0,
    );

    const debtRows = await db
      .select()
      .from(debts)
      .where(and(eq(debts.spaceId, spaceId), isNull(debts.deletedAt), eq(debts.status, 'active')));
    const installmentsMap = await installmentsByDebtIds(
      db,
      debtRows.map((d) => d.id),
    );
    let owe = 0;
    let owed = 0;
    let property = 0;
    for (const d of debtRows) {
      const outstanding = summaryOf(installmentsMap.get(d.id) ?? [], t).outstandingPrincipal;
      if (d.direction === 'i_owe') {
        owe += outstanding;
        if (d.assetValue !== null && d.completionConfirmed) property += d.assetValue;
      } else {
        owed += outstanding;
      }
    }

    // Valores de terceiros em trânsito (Fase 15.3): saldo líquido positivo é dinheiro
    // de terceiro parado na conta (passivo); negativo é valor pago aguardando devolução (ativo).
    const [thirdPartyRow] = await db
      .select({
        net: sql<string>`coalesce(sum(case when ${transactions.type} = 'income' then ${transactions.amount} when ${transactions.type} = 'expense' then -${transactions.amount} else 0 end), 0)`,
      })
      .from(transactions)
      .innerJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(transactions.status, 'settled'),
          lte(transactions.date, t),
          eq(categories.systemKey, 'third_party'),
        ),
      );
    const netThirdParty = Number(thirdPartyRow?.net ?? 0);

    const assetLines: NetWorthLine[] = [
      { label: 'Contas', amount: positive },
      { label: 'A receber de pessoas', amount: owed },
      {
        label: 'A receber de terceiros (em trânsito)',
        amount: netThirdParty < 0 ? -netThirdParty : 0,
      },
      { label: 'Imóveis entregues', amount: property },
    ].filter((l) => l.amount > 0);
    const liabilityLines: NetWorthLine[] = [
      { label: 'Faturas de cartão em aberto', amount: invoicesOpen },
      { label: 'Contas no negativo', amount: negative },
      { label: 'Valores de terceiros em trânsito', amount: netThirdParty > 0 ? netThirdParty : 0 },
      { label: 'Dívidas e financiamentos', amount: owe },
    ].filter((l) => l.amount > 0);
    return { ...netWorth(assetLines, liabilityLines), assetLines, liabilityLines };
  });

  /** Painel consolidado de valores de terceiros em trânsito agrupados por pessoa (22.2 #1). */
  app.get('/reports/third-party', async (request): Promise<ThirdPartySummary> => {
    const spaceId = spaceIdOf(request);
    const rows = await db
      .select({
        id: transactions.id,
        date: transactions.date,
        description: transactions.description,
        type: transactions.type,
        amount: transactions.amount,
        pixCounterparty: transactions.pixCounterparty,
        contactName: contacts.name,
        accountName: accounts.name,
        cardName: creditCards.name,
        invoiceMonth: invoices.referenceMonth,
      })
      .from(transactions)
      .innerJoin(categories, eq(categories.id, transactions.categoryId))
      .leftJoin(contacts, eq(contacts.id, transactions.contactId))
      .leftJoin(accounts, eq(accounts.id, transactions.accountId))
      .leftJoin(creditCards, eq(creditCards.id, transactions.cardId))
      .leftJoin(invoices, eq(invoices.id, transactions.invoiceId))
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(categories.systemKey, 'third_party'),
        ),
      )
      .orderBy(desc(transactions.date), desc(transactions.id));

    return summarizeThirdParty(
      rows
        .filter((r) => r.type === 'income' || r.type === 'expense')
        .map((r) => ({
          id: r.id,
          date: r.date,
          description: r.description,
          type: r.type as 'income' | 'expense',
          amount: r.amount,
          contactName: r.contactName ?? null,
          pixCounterparty: r.pixCounterparty ?? null,
          accountName: r.accountName ?? null,
          cardName: r.cardName ?? null,
          invoiceMonth: r.invoiceMonth ?? null,
        })),
    );
  });

  /** Ritual guiado de Fechamento do Mês (22.2 #5). */
  app.get('/month-close', async (request): Promise<MonthCloseReport> => {
    const spaceId = spaceIdOf(request);
    const query = monthCloseQuerySchema.parse(request.query ?? {});
    const t = today();
    const curMonth = yearMonthOf(t);
    const curDay = Number(t.slice(8, 10));
    const month = query.month ?? (curDay <= 5 ? addYearMonths(curMonth, -1) : curMonth);
    const staleThreshold = addDays(t, -15);

    const [
      cardRows,
      accountRows,
      uncatRows,
      reimbRows,
      thirdPartyRows,
      expensesByMonth,
      incomesByMonth,
      budgets,
    ] = await Promise.all([
      db
        .select()
        .from(creditCards)
        .where(
          and(
            eq(creditCards.spaceId, spaceId),
            isNull(creditCards.deletedAt),
            isNull(creditCards.archivedAt),
          ),
        ),
      db
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            isNull(accounts.deletedAt),
            isNull(accounts.archivedAt),
            isNull(accounts.parentAccountId),
          ),
        ),
      db
        .select({ id: transactions.id })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            isNull(transactions.categoryId),
            isNull(transactions.transferId),
            isNull(transactions.invoicePaymentId),
            sql`${transactions.type} in ('income', 'expense')`,
          ),
        ),
      db
        .select({ id: transactions.id })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            eq(categories.systemKey, 'reimbursement'),
            sql`${transactions.reimbursesTransactionId} is null`,
          ),
        ),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          description: transactions.description,
          type: transactions.type,
          amount: transactions.amount,
          pixCounterparty: transactions.pixCounterparty,
          contactName: contacts.name,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .leftJoin(contacts, eq(contacts.id, transactions.contactId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(categories.systemKey, 'third_party'),
          ),
        ),
      totalsByMonth(db, spaceId, month, month, 'expense'),
      totalsByMonth(db, spaceId, month, month, 'income'),
      budgetStatuses(db, spaceId, month),
    ]);

    const ledgers = await Promise.all(cardRows.map((c) => cardLedger(db, c, t)));
    const unpaidClosedInvoicesCount = ledgers.reduce(
      (sum, l) =>
        sum +
        l.rows.filter(
          (r) =>
            r.remaining > 0 &&
            (r.status === 'closed' || r.status === 'overdue' || r.status === 'partial'),
        ).length,
      0,
    );
    const staleAccountsCount = accountRows.filter(
      (a) => !a.lastReconciledAt || a.lastReconciledAt < staleThreshold,
    ).length;

    const thirdPartySummary = summarizeThirdParty(
      thirdPartyRows
        .filter((r) => r.type === 'income' || r.type === 'expense')
        .map((r) => ({
          id: r.id,
          date: r.date,
          description: r.description,
          type: r.type as 'income' | 'expense',
          amount: r.amount,
          contactName: r.contactName ?? null,
          pixCounterparty: r.pixCounterparty ?? null,
          accountName: null,
          cardName: null,
          invoiceMonth: null,
        })),
    );

    const expMap = expensesByMonth.get(month) ?? new Map<string, number>();
    const incMap = incomesByMonth.get(month) ?? new Map<string, number>();
    const expense = [...expMap.values()].reduce((s, v) => s + v, 0);
    const income = [...incMap.values()].reduce((s, v) => s + v, 0);
    const exceededBudgets = budgets.filter((b) => b.progress.level === 'exceeded').length;

    const evaluated = evaluateMonthClose({
      month,
      unpaidClosedInvoicesCount,
      staleAccountsCount,
      uncategorizedCount: uncatRows.length,
      unlinkedReimbursementsCount: reimbRows.length,
      openThirdPartyGroupsCount: thirdPartySummary.openGroupsCount,
      exceededBudgetsCount: exceededBudgets,
    });

    return {
      month,
      ...evaluated,
      summary: {
        income,
        expense,
        balance: income - expense,
        savingsRate: savingsRate(income, expense),
        exceededBudgets,
      },
    };
  });
}
