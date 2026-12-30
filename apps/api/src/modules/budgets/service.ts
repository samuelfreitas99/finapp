import {
  addYearMonths,
  budgetProgress,
  rolloverCarry,
  todayIn,
  yearMonthOf,
  type BudgetMonth,
  type BudgetProgress,
  type YearMonth,
} from '@finapp/core';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { budgets, categories, invoices, transactions } from '../../db/schema';

/** Quantos meses para trás a sobra acumulada olha. */
const ROLLOVER_MONTHS = 12;

type BudgetRow = typeof budgets.$inferSelect;

/** Chave das linhas sem categoria nos totais por categoria. */
export const NO_CATEGORY = 'none';

/**
 * Totais efetivados por mês de competência e categoria (subcategoria soma na mãe), sem
 * categorias técnicas. Despesa: cartão pela fatura, conta pela data; estorno no cartão
 * abate. Receita: pela data. Lançamentos sem categoria ficam em `NO_CATEGORY`.
 */
export async function totalsByMonth(
  db: Db,
  spaceId: string,
  from: YearMonth,
  to: YearMonth,
  kind: 'expense' | 'income' = 'expense',
): Promise<Map<string, Map<string, number>>> {
  const competence = sql<string>`coalesce(${invoices.referenceMonth}, substr(${transactions.date}::text, 1, 7))`;
  const group = sql<string | null>`coalesce(${categories.parentId}, ${categories.id})::text`;
  const typeFilter =
    kind === 'expense'
      ? sql`(${transactions.type} = 'expense' or (${transactions.type} = 'income' and ${transactions.invoiceId} is not null))`
      : sql`(${transactions.type} = 'income' and ${transactions.invoiceId} is null and ${transactions.reimbursesTransactionId} is null)`;
  const sign =
    kind === 'expense'
      ? sql`case when ${transactions.type} = 'expense' then ${transactions.amount} else -${transactions.amount} end`
      : sql`${transactions.amount}`;
  const rows = await db
    .select({
      month: competence,
      categoryId: group,
      amount: sql<string>`sum(${sign})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .leftJoin(invoices, eq(invoices.id, transactions.invoiceId))
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        isNull(transactions.deletedAt),
        eq(transactions.status, 'settled'),
        sql`(${categories.id} is null or ${categories.isSystem} = false)`,
        typeFilter,
        sql`${competence} between ${from} and ${to}`,
      ),
    )
    .groupBy(competence, group);
  const byMonth = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const m = byMonth.get(r.month) ?? new Map<string, number>();
    m.set(r.categoryId ?? NO_CATEGORY, Number(r.amount));
    byMonth.set(r.month, m);
  }

  // Reembolsos ligados a uma despesa original (Fase 15.3) abatem o gasto líquido
  // da categoria e do mês de competência da despesa original, nunca virando receita.
  if (kind === 'expense') {
    const reimbRows = await db.execute<{
      month: string;
      category_id: string | null;
      amount: string;
    }>(sql`
      select
        coalesce(orig_inv.reference_month, substr(orig.date::text, 1, 7)) as month,
        coalesce(orig_cat.parent_id, orig_cat.id)::text as category_id,
        sum(reimb.amount)::text as amount
      from transactions reimb
      inner join transactions orig on orig.id = reimb.reimburses_transaction_id
      left join categories orig_cat on orig_cat.id = orig.category_id
      left join invoices orig_inv on orig_inv.id = orig.invoice_id
      where reimb.space_id = ${spaceId}
        and reimb.deleted_at is null
        and reimb.status = 'settled'
        and reimb.type = 'income'
        and orig.space_id = ${spaceId}
        and orig.deleted_at is null
        and orig.status = 'settled'
        and orig.type = 'expense'
        and (orig_cat.id is null or orig_cat.is_system = false)
        and coalesce(orig_inv.reference_month, substr(orig.date::text, 1, 7)) between ${from} and ${to}
      group by 1, 2
    `);
    for (const r of reimbRows.rows) {
      const m = byMonth.get(r.month);
      if (!m) continue;
      const key = r.category_id ?? NO_CATEGORY;
      const current = m.get(key) ?? 0;
      const next = Math.max(0, current - Number(r.amount));
      if (next === 0) m.delete(key);
      else m.set(key, next);
    }
  }

  return byMonth;
}

/** Despesas efetivadas por mês e categoria (base dos orçamentos). */
export const spentByMonth = (db: Db, spaceId: string, from: YearMonth, to: YearMonth) =>
  totalsByMonth(db, spaceId, from, to, 'expense');

/** Orçamento vigente da categoria no mês: o do mês, senão o geral. */
export function effectiveBudget(rows: readonly BudgetRow[], categoryId: string, month: string) {
  const mine = rows.filter((b) => b.categoryId === categoryId);
  return mine.find((b) => b.month === month) ?? mine.find((b) => b.month === null) ?? null;
}

export interface BudgetStatus {
  budget: BudgetRow;
  progress: BudgetProgress;
}

/** Situação de todos os orçamentos do espaço num mês (com sobra acumulada). */
export async function budgetStatuses(
  db: Db,
  spaceId: string,
  month: YearMonth,
): Promise<BudgetStatus[]> {
  const rows = await db
    .select()
    .from(budgets)
    .where(and(eq(budgets.spaceId, spaceId), isNull(budgets.deletedAt)));
  if (!rows.length) return [];
  const first = addYearMonths(month, -ROLLOVER_MONTHS);
  const spent = await spentByMonth(db, spaceId, first, month);

  const categoryIds = [...new Set(rows.map((b) => b.categoryId))];
  const result: BudgetStatus[] = [];
  for (const categoryId of categoryIds) {
    const budget = effectiveBudget(rows, categoryId, month);
    if (!budget) continue;
    const spentOf = (m: string) => spent.get(m)?.get(categoryId) ?? 0;
    let carry = 0;
    if (budget.rollover) {
      // Usa o mês em America/Sao_Paulo da criação mais antiga da categoria (um override
      // mensal criado depois não deve apagar a sobra acumulada do orçamento geral).
      const earliest = rows
        .filter((r) => r.categoryId === categoryId)
        .reduce((min, r) => (r.createdAt < min ? r.createdAt : min), budget.createdAt);
      const since = yearMonthOf(todayIn(undefined, earliest));
      const history: BudgetMonth[] = [];
      for (let i = ROLLOVER_MONTHS; i >= 1; i--) {
        const m = addYearMonths(month, -i);
        if (m < since) continue;
        const past = effectiveBudget(rows, categoryId, m);
        if (!past) continue;
        history.push({ limit: past.amount, spent: spentOf(m) });
      }
      carry = rolloverCarry(history);
    }
    result.push({
      budget,
      progress: budgetProgress({ limit: budget.amount, spent: spentOf(month) }, carry),
    });
  }
  return result;
}
