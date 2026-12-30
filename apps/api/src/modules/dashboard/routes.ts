import {
  addDays,
  categoryBreakdown,
  diffYearMonths,
  endOfMonth,
  isPastDue,
  lowestProjectedBalance,
  projectCashFlow,
  splitAvailableAndReserved,
  yearMonthOf,
  type ISODate,
} from '@finapp/core';
import { dashboardQuerySchema, type Dashboard } from '@finapp/shared';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/client';
import { accounts, categories, transactions } from '../../db/schema';
import { balancesFor } from '../accounts/service';
import { budgetStatuses, NO_CATEGORY, totalsByMonth } from '../budgets/service';
import { collectCoverageGaps, collectProjectionEntries } from '../projection/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { enrichTransactions } from '../transactions/service';

const UPCOMING_DAYS = 7;
const UPCOMING_LIMIT = 10;
const LOWEST_HORIZON_DAYS = 60;

/** Retrato do espaço no mês: saldo, previsto, atenção, gastos por categoria (competência) e 60d. */
export async function buildDashboard(
  db: Db,
  spaceId: string,
  month: string,
  t: ISODate,
): Promise<Dashboard> {
  const from = `${month}-01`;
  const forecastDate = endOfMonth(from);
  const upcomingUntil = addDays(t, UPCOMING_DAYS);
  const lowestUntil = addDays(t, LOWEST_HORIZON_DAYS);
  const collectUntil = [forecastDate, upcomingUntil, lowestUntil].sort().at(-1) as ISODate;

  const live = and(eq(transactions.spaceId, spaceId), isNull(transactions.deletedAt));
  const [
    rows,
    plannedSums,
    expenseByMonth,
    incomeByMonth,
    budgetsOfMonth,
    upcomingRows,
    pastRows,
    collected,
    coverageGaps,
  ] = await Promise.all([
    db
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
      ),
    db
      .select({
        type: transactions.type,
        amount: sql<string>`sum(${transactions.amount})`,
      })
      .from(transactions)
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          live,
          eq(transactions.status, 'planned'),
          isNull(transactions.invoiceId),
          gte(transactions.date, from),
          lte(transactions.date, forecastDate),
          or(
            isNull(categories.id),
            eq(categories.isSystem, false),
            isNotNull(transactions.debtInstallmentId),
          ),
          inArray(transactions.type, ['income', 'expense']),
        ),
      )
      .groupBy(transactions.type),
    totalsByMonth(db, spaceId, month, month, 'expense'),
    totalsByMonth(db, spaceId, month, month, 'income'),
    budgetStatuses(db, spaceId, month),
    db
      .select()
      .from(transactions)
      .where(
        and(
          live,
          eq(transactions.status, 'planned'),
          isNull(transactions.invoiceId),
          lte(transactions.date, upcomingUntil),
        ),
      )
      .orderBy(asc(transactions.date), asc(transactions.id))
      .limit(UPCOMING_LIMIT),
    db
      .select({ date: transactions.date })
      .from(transactions)
      .where(
        and(
          live,
          eq(transactions.status, 'planned'),
          isNull(transactions.invoiceId),
          lt(transactions.date, t),
        ),
      ),
    collectProjectionEntries(db, spaceId, t, collectUntil),
    collectCoverageGaps(db, spaceId, t, 10),
  ]);

  const [imported] = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(and(eq(transactions.spaceId, spaceId), isNotNull(transactions.importKey)))
    .limit(1);

  // Entradas/Saídas efetivadas do mês pela mesma regra dos Relatórios (competência, sem técnicas; 14.1).
  const expMap = expenseByMonth.get(month) ?? new Map<string, number>();
  const incMap = incomeByMonth.get(month) ?? new Map<string, number>();
  const expenseSettled = [...expMap.values()].reduce((s, v) => s + v, 0);
  const incomeSettled = [...incMap.values()].reduce((s, v) => s + v, 0);
  const incomePlanned = Number(plannedSums.find((s) => s.type === 'income')?.amount ?? 0);
  const expensePlanned = Number(plannedSums.find((s) => s.type === 'expense')?.amount ?? 0);

  // Top 5 categorias de gasto + nomes dos orçamentos estourados.
  const overBudgets = budgetsOfMonth.filter((b) => b.progress.level === 'exceeded');
  const neededCatIds = [
    ...new Set([
      ...[...expMap.keys()].filter((id) => id !== NO_CATEGORY),
      ...overBudgets.map((b) => b.budget.categoryId),
    ]),
  ];
  const catRows = neededCatIds.length
    ? await db.select().from(categories).where(inArray(categories.id, neededCatIds))
    : [];
  const catById = new Map(catRows.map((c) => [c.id, c]));

  const breakdown = categoryBreakdown(
    [...expMap].map(([id, amount]) => ({
      id,
      name: id === NO_CATEGORY ? 'Sem categoria' : (catById.get(id)?.name ?? 'Categoria'),
      amount,
    })),
    5,
  );
  const topCategories = breakdown.items.map((i) => ({
    ...i,
    color: catById.get(i.id)?.color ?? null,
  }));
  const overBudget = overBudgets
    .map((b) => ({
      categoryId: b.budget.categoryId,
      categoryName: catById.get(b.budget.categoryId)?.name ?? 'Categoria',
      limit: b.progress.available,
      spent: b.progress.spent,
      overBy: Math.max(0, b.progress.spent - b.progress.available),
    }))
    .sort((a, b) => b.overBy - a.overBy);

  // Mesma fonte e cálculo do Planejamento (ADR-021) para o mês corrente e futuros.
  const currentMonth = yearMonthOf(t);
  const monthDiff = diffYearMonths(currentMonth, month);
  const balance = collected.startingBalance;
  const includedAccounts = rows.filter((r) => r.includeInTotals);
  const currentBalances = includedAccounts.length
    ? await balancesFor(db, spaceId, includedAccounts, t, forecastDate)
    : new Map<string, { current: number; forecast: number }>();
  const split = splitAvailableAndReserved(
    includedAccounts.map((r) => ({
      balance: currentBalances.get(r.id)?.current ?? 0,
      includeInTotals: r.includeInTotals,
      isReserve: r.isReserve || r.parentAccountId !== null,
    })),
  );
  let forecastBalance: number;
  let toPay: number;
  if (monthDiff >= 0 && monthDiff < 36) {
    const projected = projectCashFlow({
      startingBalance: balance,
      startMonth: currentMonth,
      today: t,
      months: monthDiff + 1,
      entries: collected.entries,
    })[monthDiff];
    forecastBalance = projected ? projected.closingBalance : balance;
    toPay = projected ? projected.committed + projected.otherExpenses : 0;
  } else {
    forecastBalance = [...currentBalances.values()].reduce((s, b) => s + b.forecast, 0);
    toPay = expensePlanned;
  }

  const lowestBalance60d = lowestProjectedBalance(balance, collected.entries, {
    today: t,
    horizonDays: LOWEST_HORIZON_DAYS,
  });

  const upcomingInvoices = collected.unpaidInvoices
    .filter((inv) => inv.dueDate <= upcomingUntil)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.cardName.localeCompare(b.cardName));

  const upcoming = await enrichTransactions(db, upcomingRows);

  return {
    today: t,
    month,
    balance,
    availableBalance: split.available,
    reservedBalance: split.reserved,
    forecastBalance,
    forecastDate,
    toPay,
    income: { settled: incomeSettled, planned: incomePlanned },
    expense: { settled: expenseSettled, planned: expensePlanned },
    upcoming,
    upcomingInvoices,
    // Vencido em fim de semana/feriado ainda pode ser pago no dia útil seguinte.
    overdueCount: pastRows.filter((r) => isPastDue(r.date, t)).length,
    coverageGaps,
    topCategories,
    overBudget,
    lowestBalance60d,
    hasAccounts: rows.length > 0,
    hasImports: Boolean(imported),
  };
}

/** Início: saldo, previsto no fim do mês, receitas x despesas e próximos vencimentos. */
export function dashboardRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  app.get('/dashboard', async (request): Promise<Dashboard> => {
    const spaceId = spaceIdOf(request);
    const query = dashboardQuerySchema.parse(request.query);
    const t = today();
    return buildDashboard(db, spaceId, query.month ?? yearMonthOf(t), t);
  });
}
