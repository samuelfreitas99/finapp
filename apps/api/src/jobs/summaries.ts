import {
  addDays,
  buildSummary,
  isoWeekKey,
  monthName,
  parseISODate,
  weekdayOf,
  yearMonthOf,
  addYearMonths,
  type ISODate,
  type YearMonth,
} from '@finapp/core';
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { formatBrlForAi, type AiProvider } from '../ai';
import type { Db } from '../db/client';
import {
  accounts,
  categories,
  creditCards,
  notificationSettings,
  notifications,
  transactions,
} from '../db/schema';
import { sanitizeAssistantReply } from '../modules/assistant/guardrails';
import { NO_CATEGORY, totalsByMonth } from '../modules/budgets/service';
import { cardLedger } from '../modules/cards/service';
import { userSpaces } from '../modules/spaces/access';

interface Totals {
  income: number;
  expense: number;
  /** Despesa por categoria (a categoria-mãe soma as subcategorias). */
  byCategory: Map<string, number>;
}

/**
 * Receitas e despesas efetivadas de um espaço numa faixa de datas (sem categorias técnicas),
 * abatendo estornos de cartão e reembolsos vinculados à despesa original.
 */
async function periodTotals(db: Db, spaceId: string, from: ISODate, to: ISODate): Promise<Totals> {
  const group = sql<string | null>`coalesce(${categories.parentId}, ${categories.id})::text`;
  const rows = await db
    .select({
      type: transactions.type,
      isCardRefund: sql<boolean>`(${transactions.type} = 'income' and ${transactions.invoiceId} is not null)`,
      categoryId: group,
      amount: sql<string>`sum(${transactions.amount})`,
    })
    .from(transactions)
    .leftJoin(categories, eq(categories.id, transactions.categoryId))
    .where(
      and(
        eq(transactions.spaceId, spaceId),
        isNull(transactions.deletedAt),
        eq(transactions.status, 'settled'),
        inArray(transactions.type, ['income', 'expense']),
        gte(transactions.date, from),
        lte(transactions.date, to),
        sql`(${categories.id} is null or ${categories.isSystem} = false)`,
        sql`not (${transactions.type} = 'income' and ${transactions.invoiceId} is null and ${transactions.reimbursesTransactionId} is not null)`,
      ),
    )
    .groupBy(
      transactions.type,
      sql`(${transactions.type} = 'income' and ${transactions.invoiceId} is not null)`,
      group,
    );
  const reimbRows = await db.execute<{ category_id: string | null; amount: string }>(sql`
    select
      coalesce(orig_cat.parent_id, orig_cat.id)::text as category_id,
      sum(reimb.amount)::text as amount
    from transactions reimb
    inner join transactions orig on orig.id = reimb.reimburses_transaction_id
    left join categories orig_cat on orig_cat.id = orig.category_id
    where reimb.space_id = ${spaceId}
      and reimb.deleted_at is null
      and reimb.status = 'settled'
      and reimb.type = 'income'
      and orig.space_id = ${spaceId}
      and orig.deleted_at is null
      and orig.status = 'settled'
      and orig.type = 'expense'
      and (orig_cat.id is null or orig_cat.is_system = false)
      and orig.date between ${from} and ${to}
    group by 1
  `);
  const catIds = [
    ...new Set([
      ...rows.flatMap((r) => (r.categoryId ? [r.categoryId] : [])),
      ...reimbRows.rows.flatMap((r) => (r.category_id ? [r.category_id] : [])),
    ]),
  ];
  const names = new Map(
    (catIds.length
      ? await db
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(inArray(categories.id, catIds))
      : []
    ).map((c) => [c.id, c.name]),
  );
  const totals: Totals = { income: 0, expense: 0, byCategory: new Map() };
  for (const r of rows) {
    const amount = Number(r.amount);
    if (r.type === 'income' && !r.isCardRefund) totals.income += amount;
    else {
      const signed = r.isCardRefund ? -amount : amount;
      totals.expense += signed;
      const name = (r.categoryId ? names.get(r.categoryId) : null) ?? 'Sem categoria';
      totals.byCategory.set(name, (totals.byCategory.get(name) ?? 0) + signed);
    }
  }
  for (const r of reimbRows.rows) {
    const amount = Number(r.amount);
    totals.expense -= amount;
    const name = (r.category_id ? names.get(r.category_id) : null) ?? 'Sem categoria';
    totals.byCategory.set(name, (totals.byCategory.get(name) ?? 0) - amount);
  }
  totals.expense = Math.max(0, totals.expense);
  for (const [k, v] of totals.byCategory) {
    if (v <= 0) totals.byCategory.delete(k);
  }
  return totals;
}

/** Totais mensais alinhados a Relatórios e Início (`totalsByMonth`, por competência). */
async function monthTotals(db: Db, spaceId: string, month: YearMonth): Promise<Totals> {
  const [expByMonth, incByMonth] = await Promise.all([
    totalsByMonth(db, spaceId, month, month, 'expense'),
    totalsByMonth(db, spaceId, month, month, 'income'),
  ]);
  const expMap = expByMonth.get(month) ?? new Map<string, number>();
  const incMap = incByMonth.get(month) ?? new Map<string, number>();
  const income = [...incMap.values()].reduce((s, v) => s + v, 0);
  const ids = [...expMap.keys()].filter((id) => id !== NO_CATEGORY);
  const names = new Map(
    (ids.length
      ? await db
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(inArray(categories.id, ids))
      : []
    ).map((c) => [c.id, c.name]),
  );
  const byCategory = new Map<string, number>();
  let expense = 0;
  for (const [id, amount] of expMap) {
    if (amount <= 0) continue;
    expense += amount;
    const name = id === NO_CATEGORY ? 'Sem categoria' : (names.get(id) ?? 'Sem categoria');
    byCategory.set(name, (byCategory.get(name) ?? 0) + amount);
  }
  return { income, expense, byCategory };
}

/** Vencimentos entre `from` e `to`: despesas previstas em conta e faturas a pagar. */
async function upcomingDues(db: Db, spaceId: string, from: ISODate, to: ISODate) {
  const accountRows = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(
      and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
    );
  let count = 0;
  let total = 0;
  if (accountRows.length) {
    const [row] = await db
      .select({
        n: sql<string>`count(*)`,
        total: sql<string>`coalesce(sum(${transactions.amount}), 0)`,
      })
      .from(transactions)
      .where(
        and(
          eq(transactions.spaceId, spaceId),
          isNull(transactions.deletedAt),
          eq(transactions.status, 'planned'),
          eq(transactions.type, 'expense'),
          inArray(
            transactions.accountId,
            accountRows.map((a) => a.id),
          ),
          gte(transactions.date, from),
          lte(transactions.date, to),
        ),
      );
    count += Number(row?.n ?? 0);
    total += Number(row?.total ?? 0);
  }
  const cards = await db
    .select()
    .from(creditCards)
    .where(
      and(
        eq(creditCards.spaceId, spaceId),
        isNull(creditCards.deletedAt),
        isNull(creditCards.archivedAt),
      ),
    );
  for (const card of cards) {
    const ledger = await cardLedger(db, card, from);
    for (const r of ledger.rows) {
      if (r.remaining > 0 && r.dueDate >= from && r.dueDate <= to) {
        count++;
        total += r.remaining;
      }
    }
  }
  return { count, total };
}

const sum = (list: Totals[]): Totals => {
  const out: Totals = { income: 0, expense: 0, byCategory: new Map() };
  for (const t of list) {
    out.income += t.income;
    out.expense += t.expense;
    for (const [k, v] of t.byCategory) out.byCategory.set(k, (out.byCategory.get(k) ?? 0) + v);
  }
  return out;
};

const top = (t: Totals) =>
  [...t.byCategory]
    .map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, 3);

const dateBR = (d: ISODate) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

function shortAiTip(raw: string | null): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  const firstSentence = cleaned.split(/(?<=[.!?])\s+/)[0] ?? cleaned;
  if (firstSentence.length <= 140) return firstSentence;
  return `${firstSentence.slice(0, 137).trimEnd()}…`;
}

/**
 * Resumos por push, para quem ligou o aviso: toda segunda-feira o da semana que passou
 * (com o que vence nos próximos 7 dias) e todo dia 1º o do mês anterior. Cada resumo reúne
 * todos os espaços do usuário e sai uma vez por período (chave `tipo:período`).
 */
export async function generateSummaries(db: Db, today: ISODate, ai?: AiProvider): Promise<number> {
  const weekly = weekdayOf(today) === 1;
  const monthly = parseISODate(today).day === 1;
  if (!weekly && !monthly) return 0;

  const wanted = [
    ...(weekly ? ['weekly_summary' as const] : []),
    ...(monthly ? ['monthly_summary' as const] : []),
  ];
  const subs = await db
    .select({ userId: notificationSettings.userId, type: notificationSettings.type })
    .from(notificationSettings)
    .where(and(inArray(notificationSettings.type, wanted), eq(notificationSettings.enabled, true)));

  let created = 0;
  for (const { userId, type } of subs) {
    const month = type === 'monthly_summary' ? addYearMonths(yearMonthOf(today), -1) : null;
    const dedupeKey =
      type === 'weekly_summary'
        ? `${userId}:weekly_summary:${isoWeekKey(today)}`
        : `${userId}:monthly_summary:${month ?? ''}`;
    const [existing] = await db
      .select({ id: notifications.id })
      .from(notifications)
      .where(eq(notifications.dedupeKey, dedupeKey))
      .limit(1);
    if (existing) continue;

    const mine = await userSpaces(db, userId);
    if (mine.length === 0) continue;
    let summary;
    let aiPayload: Record<string, unknown>;
    if (type === 'weekly_summary') {
      const from = addDays(today, -7);
      const to = addDays(today, -1);
      const [now, before, dues] = await Promise.all([
        Promise.all(mine.map((s) => periodTotals(db, s.id, from, to))).then(sum),
        Promise.all(
          mine.map((s) => periodTotals(db, s.id, addDays(from, -7), addDays(from, -1))),
        ).then(sum),
        Promise.all(mine.map((s) => upcomingDues(db, s.id, today, addDays(today, 6)))),
      ]);
      const upcoming = {
        count: dues.reduce((a, d) => a + d.count, 0),
        total: dues.reduce((a, d) => a + d.total, 0),
      };
      const topCategories = top(now);
      const periodLabel = `${dateBR(from)} a ${dateBR(to)}`;
      summary = buildSummary({
        kind: 'weekly',
        periodLabel,
        income: now.income,
        expense: now.expense,
        previousExpense: before.expense,
        topCategories,
        upcoming,
      });
      aiPayload = {
        tipo: 'resumo_semanal',
        periodo: periodLabel,
        receitas: formatBrlForAi(now.income),
        despesas: formatBrlForAi(now.expense),
        despesasPeriodoAnterior: formatBrlForAi(before.expense),
        topCategorias: topCategories.map((c) => ({
          categoria: c.name,
          valor: formatBrlForAi(c.amount),
        })),
        proximosVencimentos: {
          quantidade: upcoming.count,
          total: formatBrlForAi(upcoming.total),
        },
      };
    } else {
      const targetMonth = month ?? addYearMonths(yearMonthOf(today), -1);
      const prev = addYearMonths(targetMonth, -1);
      const [now, before] = await Promise.all([
        Promise.all(mine.map((s) => monthTotals(db, s.id, targetMonth))).then(sum),
        Promise.all(mine.map((s) => monthTotals(db, s.id, prev))).then(sum),
      ]);
      const topCategories = top(now);
      const periodLabel = monthName(targetMonth);
      summary = buildSummary({
        kind: 'monthly',
        periodLabel,
        income: now.income,
        expense: now.expense,
        previousExpense: before.expense,
        topCategories,
      });
      aiPayload = {
        tipo: 'resumo_mensal',
        periodo: periodLabel,
        receitas: formatBrlForAi(now.income),
        despesas: formatBrlForAi(now.expense),
        despesasPeriodoAnterior: formatBrlForAi(before.expense),
        topCategorias: topCategories.map((c) => ({
          categoria: c.name,
          valor: formatBrlForAi(c.amount),
        })),
      };
    }
    let body = summary.body;
    if (ai?.isEnabled()) {
      try {
        const rawTip = await ai.summarizeInsights(aiPayload);
        const sanitized = rawTip ? sanitizeAssistantReply(rawTip) : '';
        const tip = shortAiTip(sanitized || null);
        if (tip) body = `${body}\n${tip}`;
      } catch {
        // Fallback silencioso: mantém o resumo determinístico exato.
      }
    }
    const inserted = await db
      .insert(notifications)
      .values({
        userId,
        type,
        title: summary.title,
        body,
        url: summary.url,
        entityType: 'space',
        entityId: null,
        dedupeKey,
      })
      .onConflictDoNothing()
      .returning({ id: notifications.id });
    created += inserted.length;
  }
  return created;
}
