import {
  addDays,
  addYearMonths,
  endOfMonth,
  lowestProjectedBalance,
  projectCashFlow,
  yearMonthOf,
  type ISODate,
} from '@finapp/core';
import { and, desc, eq, gte, isNull, lte, or } from 'drizzle-orm';
import { z } from 'zod';
import type { AiToolDefinition } from '../../ai';
import type { Db } from '../../db/client';
import { categories, creditCards, debts, transactions } from '../../db/schema';
import { NO_CATEGORY, totalsByMonth } from '../budgets/service';
import { cardLedger } from '../cards/service';
import { buildDashboard } from '../dashboard/routes';
import { installmentsByDebtIds, summaryOf } from '../debts/service';
import { computeSpaceInsights, runSpaceSimulation } from '../insights/service';
import { collectProjectionEntries } from '../projection/service';

const yearMonthRe = /^\d{4}-(0[1-9]|1[0-2])$/;
const brl = (cents: number) =>
  (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

export const TOOL_LABELS: Record<string, string> = {
  get_dashboard_summary: 'Resumo do mês',
  get_category_spending: 'Gastos por categoria',
  get_top_expenses: 'Maiores despesas',
  get_cards_and_invoices: 'Cartões e faturas',
  get_projection: 'Projeção de saldo',
  get_debts_summary: 'Dívidas e empréstimos',
  get_insights: 'Análises e recorrências',
  simulate_scenario: 'Simulação “E se…”',
};

export const ASSISTANT_TOOLS: readonly AiToolDefinition[] = [
  {
    name: 'get_dashboard_summary',
    description:
      'Retorna saldo atual, saldo previsto, receitas e despesas efetivadas, a pagar e faturas próximas do mês.',
    parameters: {
      type: 'object',
      properties: {
        month: { type: 'string', description: 'Mês no formato YYYY-MM (opcional).' },
      },
    },
  },
  {
    name: 'get_category_spending',
    description:
      'Retorna gastos ou receitas efetivados agrupados por categoria no período YYYY-MM.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Mês inicial YYYY-MM.' },
        to: { type: 'string', description: 'Mês final YYYY-MM.' },
        kind: { type: 'string', enum: ['expense', 'income'] },
      },
      required: ['from', 'to', 'kind'],
    },
  },
  {
    name: 'get_top_expenses',
    description: 'Lista as maiores despesas efetivadas (excluindo transferências e ajustes).',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Data inicial YYYY-MM-DD.' },
        to: { type: 'string', description: 'Data final YYYY-MM-DD.' },
        limit: { type: 'integer', description: 'Quantidade (1 a 15).' },
      },
    },
  },
  {
    name: 'get_cards_and_invoices',
    description:
      'Retorna cartões ativos e o restante a pagar de cada fatura aberta/fechada/atrasada.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_projection',
    description:
      'Retorna projeção de fluxo de caixa e menor saldo previsto para os próximos meses.',
    parameters: {
      type: 'object',
      properties: {
        months: { type: 'integer', description: 'Número de meses (1 a 12).' },
        includeCardAverage: { type: 'boolean' },
      },
    },
  },
  {
    name: 'get_debts_summary',
    description: 'Retorna dívidas e empréstimos ativos (o que devo e o que me devem).',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_insights',
    description:
      'Retorna padrões recorrentes detectados, aumentos por categoria, reajustes, gastos fora do padrão e comprometimento de renda.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'simulate_scenario',
    description:
      'Simula o impacto estimado de um gasto/receita extra mensal ou pontual na projeção futura.',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string' },
        months: { type: 'integer' },
        monthlyExpenseDeltaCents: { type: 'integer' },
        monthlyIncomeDeltaCents: { type: 'integer' },
        oneTimeExpenseCents: { type: 'integer' },
      },
      required: ['label'],
    },
  },
];

const categoryArgsSchema = z.object({
  from: z.string().regex(yearMonthRe),
  to: z.string().regex(yearMonthRe),
  kind: z.enum(['expense', 'income']).default('expense'),
});

const topExpensesArgsSchema = z.object({
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(15).default(8),
});

const projectionArgsSchema = z.object({
  months: z.coerce.number().int().min(1).max(12).default(3),
  includeCardAverage: z.boolean().optional(),
});

const simulateArgsSchema = z.object({
  label: z.string().trim().min(1).max(80),
  months: z.coerce.number().int().min(1).max(12).default(6),
  monthlyExpenseDeltaCents: z.coerce.number().int().min(0).max(100_000_000).default(0),
  monthlyIncomeDeltaCents: z.coerce.number().int().min(0).max(100_000_000).default(0),
  oneTimeExpenseCents: z.coerce.number().int().min(0).max(100_000_000).default(0),
});

/**
 * Executa exclusivamente ferramentas determinísticas e somente-leitura,
 * sempre presas ao `spaceId` autenticado. Zero SQL arbitrário.
 */
export async function executeAssistantTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  ctx: { db: Db; spaceId: string; today: ISODate },
): Promise<unknown> {
  const { db, spaceId, today } = ctx;
  const currentMonth = yearMonthOf(today);

  switch (toolName) {
    case 'get_dashboard_summary': {
      const month =
        typeof rawArgs.month === 'string' && yearMonthRe.test(rawArgs.month)
          ? rawArgs.month
          : currentMonth;
      const d = await buildDashboard(db, spaceId, month, today);
      return {
        month: d.month,
        currentBalance: brl(d.balance),
        forecastBalance: brl(d.forecastBalance),
        lowestBalance60d: {
          date: d.lowestBalance60d.date,
          balance: brl(d.lowestBalance60d.balance),
        },
        incomeSettled: brl(d.income.settled),
        expenseSettled: brl(d.expense.settled),
        toPay: brl(d.toPay),
        overdueCount: d.overdueCount,
        topCategories: d.topCategories.map((c) => ({ name: c.name, amount: brl(c.amount) })),
        note: 'Saldo atual e efetivados são confirmados; saldo previsto é estimativa.',
      };
    }
    case 'get_category_spending': {
      const parsedArgs = categoryArgsSchema.safeParse({
        from: rawArgs.from ?? currentMonth,
        to: rawArgs.to ?? currentMonth,
        kind: rawArgs.kind ?? 'expense',
      });
      if (!parsedArgs.success) {
        return {
          error: 'Parâmetros inválidos para consulta',
          issues: parsedArgs.error.issues.map((i) => i.message),
        };
      }
      const args = parsedArgs.data;
      const byMonth = await totalsByMonth(db, spaceId, args.from, args.to, args.kind);
      const cats = await db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(eq(categories.spaceId, spaceId));
      const catNames = new Map(cats.map((c) => [c.id, c.name]));
      const sums = new Map<string, number>();
      for (const monthMap of byMonth.values()) {
        for (const [id, amt] of monthMap) sums.set(id, (sums.get(id) ?? 0) + amt);
      }
      const items = [...sums.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([id, amt]) => ({
          category: id === NO_CATEGORY ? 'Sem categoria' : (catNames.get(id) ?? 'Categoria'),
          amount: brl(amt),
          amountCents: amt,
        }));
      const total = [...sums.values()].reduce((s, v) => s + v, 0);
      return { from: args.from, to: args.to, kind: args.kind, total: brl(total), items };
    }
    case 'get_top_expenses': {
      const parsedArgs = topExpensesArgsSchema.safeParse(rawArgs);
      if (!parsedArgs.success) {
        return {
          error: 'Parâmetros inválidos para consulta',
          issues: parsedArgs.error.issues.map((i) => i.message),
        };
      }
      const args = parsedArgs.data;
      const from = (args.from ?? `${currentMonth}-01`) as ISODate;
      const to = (args.to ?? today) as ISODate;
      const rows = await db
        .select({
          date: transactions.date,
          description: transactions.description,
          amount: transactions.amount,
          categoryName: categories.name,
        })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            eq(transactions.type, 'expense'),
            isNull(transactions.transferId),
            or(isNull(transactions.categoryId), eq(categories.isSystem, false)),
            gte(transactions.date, from),
            lte(transactions.date, to),
          ),
        )
        .orderBy(desc(transactions.amount))
        .limit(args.limit);
      const filtered = rows.map((r) => ({
        date: r.date,
        description: r.description,
        category: r.categoryName ?? 'Sem categoria',
        amount: brl(r.amount),
      }));
      return { from, to, items: filtered };
    }
    case 'get_cards_and_invoices': {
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
      const ledgers = await Promise.all(cards.map((c) => cardLedger(db, c, today)));
      const result = cards.map((c, idx) => {
        const ledger = ledgers[idx];
        const open = (ledger?.rows ?? [])
          .filter((r) => r.remaining > 0)
          .map((r) => ({
            month: r.referenceMonth,
            dueDate: r.dueDate,
            status: r.status,
            remaining: brl(r.remaining),
          }));
        return {
          card: c.name,
          totalOpen: brl((ledger?.rows ?? []).reduce((s, r) => s + r.remaining, 0)),
          invoices: open,
        };
      });
      return { cards: result };
    }
    case 'get_projection': {
      const parsedArgs = projectionArgsSchema.safeParse(rawArgs);
      if (!parsedArgs.success) {
        return {
          error: 'Parâmetros inválidos para consulta',
          issues: parsedArgs.error.issues.map((i) => i.message),
        };
      }
      const args = parsedArgs.data;
      const endMonth = addYearMonths(currentMonth, args.months - 1);
      const monthEnd = endOfMonth(`${endMonth}-01` as ISODate);
      const horizon60 = addDays(today, 60);
      const until = monthEnd > horizon60 ? monthEnd : horizon60;
      const collected = await collectProjectionEntries(db, spaceId, today, until, {
        includeCardAverage: args.includeCardAverage ?? true,
      });
      const months = projectCashFlow({
        startingBalance: collected.startingBalance,
        entries: collected.entries,
        startMonth: currentMonth,
        today,
        months: args.months,
      });
      const lowest = lowestProjectedBalance(collected.startingBalance, collected.entries, {
        today,
        horizonDays: 60,
      });
      return {
        startingBalance: brl(collected.startingBalance),
        lowestNext60Days: lowest ? { date: lowest.date, balance: brl(lowest.balance) } : null,
        months: months.map((m) => ({
          month: m.month,
          income: brl(m.income),
          fixedExpenses: brl(m.fixedExpenses),
          invoices: brl(m.invoices),
          debts: brl(m.debts),
          otherExpenses: brl(m.otherExpenses),
          closingBalance: brl(m.closingBalance),
        })),
        note: 'Projeções futuras são estimativas baseadas nos previstos e faturas cadastrados.',
      };
    }
    case 'get_debts_summary': {
      const rows = await db
        .select()
        .from(debts)
        .where(
          and(eq(debts.spaceId, spaceId), isNull(debts.deletedAt), eq(debts.status, 'active')),
        );
      const installmentsMap = await installmentsByDebtIds(
        db,
        rows.map((d) => d.id),
      );
      const items = rows.map((d) => {
        const s = summaryOf(installmentsMap.get(d.id) ?? [], today);
        return {
          name: d.name,
          direction: d.direction === 'owed_to_me' ? 'a_receber' : 'a_pagar',
          outstandingPrincipal: brl(s.outstandingPrincipal),
          remainingCount: s.remainingCount,
        };
      });
      return { debts: items };
    }
    case 'get_insights': {
      const data = await computeSpaceInsights(db, spaceId, today);
      return {
        month: data.month,
        incomeCommitmentPct: data.behavior.incomeCommitmentPct,
        subscriptionsTotal: brl(data.behavior.subscriptionsTotal),
        categorySpikes: data.behavior.categorySpikes.map((s) => ({
          category: s.categoryName,
          increasePct: s.increasePct,
          current: brl(s.currentAmount),
          previousAvg: brl(s.averagePrevious),
        })),
        recurringIncreases: data.behavior.recurringIncreases.map((r) => ({
          description: r.description,
          increasePct: r.increasePct,
          previousAvg: brl(r.previousAverage),
          lastAmount: brl(r.lastAmount),
        })),
        detectedRecurrences: data.recurringPatterns.slice(0, 10).map((p) => ({
          description: p.description,
          type: p.type,
          average: brl(p.averageAmount),
          isVariable: p.isVariable,
          alreadyRegistered: p.alreadyRegistered,
        })),
      };
    }
    case 'simulate_scenario': {
      const parsedArgs = simulateArgsSchema.safeParse(rawArgs);
      if (!parsedArgs.success) {
        return {
          error: 'Parâmetros inválidos para consulta',
          issues: parsedArgs.error.issues.map((i) => i.message),
        };
      }
      const args = parsedArgs.data;
      const sim = await runSpaceSimulation(db, spaceId, today, args.months, {
        label: args.label,
        monthlyExpenseDelta: args.monthlyExpenseDeltaCents,
        monthlyIncomeDelta: args.monthlyIncomeDeltaCents,
        oneTimeExpense: args.oneTimeExpenseCents,
      });
      return {
        label: sim.label,
        endBalance: brl(sim.endBalance),
        baseEndBalance: brl(sim.baseEndBalance),
        deltaEndBalance: brl(sim.deltaEndBalance),
        lowestBalance: brl(sim.lowestBalance),
        negativeMonths: sim.negativeMonths,
        monthlySavingsCapacity: brl(sim.monthlySavingsCapacity),
        estimated: true,
      };
    }
    default:
      return { error: `Ferramenta desconhecida: ${toolName}` };
  }
}
