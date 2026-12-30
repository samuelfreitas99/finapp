import {
  addYearMonths,
  analyzeFinancialBehavior,
  detectRecurringPatterns,
  endOfMonth,
  projectCashFlow,
  simulateScenario,
  yearMonthOf,
  type ISODate,
  type ScenarioBaseMonth,
  type ScenarioInput,
  type ScenarioSimulation,
} from '@finapp/core';
import type { InsightsResponse } from '@finapp/shared';
import { and, eq, gte, isNull, lte, or } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { categories, recurrences, transactions } from '../../db/schema';
import { totalsByMonth } from '../budgets/service';
import { collectProjectionEntries } from '../projection/service';

/**
 * Calcula padrões recorrentes (inclusive com valor variável) e análise comportamental
 * do espaço de forma 100% determinística usando `packages/core`.
 * Nunca cria ou altera lançamentos reais.
 */
export async function computeSpaceInsights(
  db: Db,
  spaceId: string,
  today: ISODate,
): Promise<Omit<InsightsResponse, 'narrative'>> {
  const currentMonth = yearMonthOf(today);
  const startMonth = addYearMonths(currentMonth, -5);
  const previousMonths = [
    addYearMonths(currentMonth, -3),
    addYearMonths(currentMonth, -2),
    addYearMonths(currentMonth, -1),
  ];
  const fromDate = `${startMonth}-01` as ISODate;

  const [txRows, recRows, catRows, expByMonth, incByMonth] = await Promise.all([
    db
      .select({
        id: transactions.id,
        date: transactions.date,
        type: transactions.type,
        amount: transactions.amount,
        description: transactions.description,
        categoryId: transactions.categoryId,
        categoryName: categories.name,
        categoryIsSystem: categories.isSystem,
      })
      .from(transactions)
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(transactions.status, 'settled'),
          isNull(transactions.transferId),
          isNull(transactions.reimbursesTransactionId),
          or(isNull(transactions.categoryId), eq(categories.isSystem, false)),
          gte(transactions.date, fromDate),
          lte(transactions.date, today),
          or(
            eq(transactions.type, 'expense'),
            and(eq(transactions.type, 'income'), isNull(transactions.invoiceId)),
          ),
        ),
      ),
    db
      .select({
        id: recurrences.id,
        description: recurrences.description,
        type: recurrences.type,
      })
      .from(recurrences)
      .where(and(eq(recurrences.spaceId, spaceId), isNull(recurrences.deletedAt))),
    db
      .select({ id: categories.id, name: categories.name })
      .from(categories)
      .where(and(eq(categories.spaceId, spaceId), isNull(categories.deletedAt))),
    totalsByMonth(db, spaceId, startMonth, currentMonth, 'expense'),
    totalsByMonth(db, spaceId, startMonth, currentMonth, 'income'),
  ]);

  const nonSystemTxs = txRows
    .filter((r) => !r.categoryIsSystem)
    .map((r) => ({
      id: r.id,
      date: r.date,
      type: r.type as 'income' | 'expense',
      amount: r.amount,
      description: r.description,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
    }));

  const recurringPatterns = detectRecurringPatterns(nonSystemTxs, recRows);
  const categoryNames = new Map(catRows.map((c) => [c.id, c.name]));

  const sumMonth = (m: Map<string, number> | undefined) =>
    m ? [...m.values()].reduce((s, v) => s + v, 0) : 0;
  const currentIncome = sumMonth(incByMonth.get(currentMonth));
  const currentExpense = sumMonth(expByMonth.get(currentMonth));

  const behavior = analyzeFinancialBehavior({
    monthlyByCategory: expByMonth,
    previousMonths,
    currentMonth,
    categoryNames,
    currentIncome,
    currentExpense,
    recurringPatterns,
    recentExpenses: nonSystemTxs.filter((t) => t.type === 'expense'),
  });

  return {
    month: currentMonth,
    currentIncome,
    currentExpense,
    recurringPatterns,
    behavior,
  };
}

/** Roda simulação "E se..." sobre a projeção oficial (`collectProjectionEntries` + `projectCashFlow`). */
export async function runSpaceSimulation(
  db: Db,
  spaceId: string,
  today: ISODate,
  months: number,
  input: ScenarioInput,
): Promise<ScenarioSimulation> {
  const fromMonth = yearMonthOf(today);
  const endMonth = addYearMonths(fromMonth, months - 1);
  const until = endOfMonth(`${endMonth}-01` as ISODate);
  const collected = await collectProjectionEntries(db, spaceId, today, until, {
    includeCardAverage: true,
  });
  const projected = projectCashFlow({
    startingBalance: collected.startingBalance,
    entries: collected.entries,
    startMonth: fromMonth,
    today,
    months,
  });
  const baseMonths: ScenarioBaseMonth[] = projected.map((m) => ({
    month: m.month,
    income: m.income,
    expense: m.fixedExpenses + m.invoices + m.debts + m.otherExpenses,
    openingBalance: m.openingBalance,
    closingBalance: m.closingBalance,
  }));
  return simulateScenario(baseMonths, input);
}
