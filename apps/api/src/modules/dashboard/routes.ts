import {
  addDays,
  diffYearMonths,
  endOfMonth,
  isPastDue,
  monthFlow,
  projectCashFlow,
  yearMonthOf,
  type ISODate,
} from '@finapp/core';
import { dashboardQuerySchema, type Dashboard } from '@finapp/shared';
import { and, asc, eq, gte, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/client';
import { accounts, categories, transactions } from '../../db/schema';
import { balancesFor } from '../accounts/service';
import { collectCoverageGaps, collectProjectionEntries } from '../projection/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { enrichTransactions } from '../transactions/service';

const UPCOMING_DAYS = 7;
const UPCOMING_LIMIT = 10;

/** Retrato do espaço no mês: saldo, previsto, receitas x despesas e próximos vencimentos. */
export async function buildDashboard(
  db: Db,
  spaceId: string,
  month: string,
  t: ISODate,
): Promise<Dashboard> {
  const from = `${month}-01`;
  const forecastDate = endOfMonth(from);
  const upcomingUntil = addDays(t, UPCOMING_DAYS);
  const collectUntil = forecastDate > upcomingUntil ? forecastDate : upcomingUntil;

  const live = and(eq(transactions.spaceId, spaceId), isNull(transactions.deletedAt));
  const [rows, sums, upcomingRows, pastRows, collected, coverageGaps] = await Promise.all([
    db
      .select()
      .from(accounts)
      .where(
        and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
      ),
    db
      .select({
        type: transactions.type,
        status: transactions.status,
        amount: sql<string>`sum(${transactions.amount})`,
      })
      .from(transactions)
      // Categorias técnicas (pagamento de fatura, ajuste, transferência, empréstimo) não
      // são receita nem gasto: a compra no cartão já conta, o dinheiro emprestado não é renda.
      .leftJoin(categories, eq(categories.id, transactions.categoryId))
      .where(
        and(
          live,
          gte(transactions.date, from),
          lte(transactions.date, forecastDate),
          or(isNull(categories.id), eq(categories.isSystem, false)),
        ),
      )
      .groupBy(transactions.type, transactions.status),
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

  const flow = monthFlow(
    sums
      .filter((s) => s.type === 'income' || s.type === 'expense')
      .map((s) => ({ type: s.type, status: s.status, amount: Number(s.amount) })),
  );

  // Mesma fonte e cálculo do Planejamento (ADR-021) para o mês corrente e futuros.
  const currentMonth = yearMonthOf(t);
  const monthDiff = diffYearMonths(currentMonth, month);
  const balance = collected.startingBalance;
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
    const included = rows.filter((r) => r.includeInTotals);
    const balances = await balancesFor(db, spaceId, included, t, forecastDate);
    forecastBalance = [...balances.values()].reduce((s, b) => s + b.forecast, 0);
    toPay = flow.expense.planned;
  }

  const upcomingInvoices = collected.unpaidInvoices
    .filter((inv) => inv.dueDate <= upcomingUntil)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.cardName.localeCompare(b.cardName));

  const upcoming = await enrichTransactions(db, upcomingRows);

  return {
    today: t,
    month,
    balance,
    forecastBalance,
    forecastDate,
    toPay,
    income: flow.income,
    expense: flow.expense,
    upcoming,
    upcomingInvoices,
    // Vencido em fim de semana/feriado ainda pode ser pago no dia útil seguinte.
    overdueCount: pastRows.filter((r) => isPastDue(r.date, t)).length,
    coverageGaps,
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
