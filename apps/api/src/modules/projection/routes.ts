import {
  addYearMonths,
  diffYearMonths,
  endOfMonth,
  isPastDue,
  projectCashFlow,
  yearMonthOf,
} from '@finapp/core';
import {
  projectionMonthParamsSchema,
  projectionMonthQuerySchema,
  projectionQuerySchema,
  type Projection,
  type ProjectionMonthDetail,
} from '@finapp/shared';
import type { FastifyInstance } from 'fastify';
import { createShortTtlCache, formatBrlForAi } from '../../ai';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { collectProjectionEntries } from './service';

/**
 * Projeção do fluxo de caixa mês a mês (RN 7): parte do saldo atual das contas que somam
 * nos totais e soma os previstos dessas contas (receitas, fixas, parcelas de carnê e
 * demais) e o que falta pagar de cada fatura no vencimento.
 */
export function projectionRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const reviewCache = createShortTtlCache<string>(5 * 60_000);
  app.get('/projection', async (request): Promise<Projection> => {
    const spaceId = spaceIdOf(request);
    const { months, includeCardAverage, propertyWorstCase } = projectionQuerySchema.parse(
      request.query,
    );
    const t = today();
    const startMonth = yearMonthOf(t);
    const lastMonth = addYearMonths(startMonth, months - 1);
    const until = endOfMonth(`${lastMonth}-01`);

    const { startingBalance, entries, cardAverageMonthly, hasPropertyWorstCase } =
      await collectProjectionEntries(db, spaceId, t, until, {
        includeCardAverage: Boolean(includeCardAverage),
        propertyWorstCase: Boolean(propertyWorstCase),
      });

    return {
      today: t,
      startingBalance,
      months: projectCashFlow({ startingBalance, startMonth, today: t, months, entries }),
      cardAverageMonthly,
      hasPropertyWorstCase,
    };
  });

  /** Análise sob demanda da projeção dos próximos 6 meses. */
  app.get('/projection/ai-review', async (request) => {
    const spaceId = spaceIdOf(request);
    const { includeCardAverage, propertyWorstCase } = projectionMonthQuerySchema.parse(
      request.query,
    );
    const t = today();
    const startMonth = yearMonthOf(t);
    const lastMonth = addYearMonths(startMonth, 5);
    const until = endOfMonth(`${lastMonth}-01`);

    const { startingBalance, entries } = await collectProjectionEntries(db, spaceId, t, until, {
      includeCardAverage: Boolean(includeCardAverage),
      propertyWorstCase: Boolean(propertyWorstCase),
    });
    const months = projectCashFlow({ startingBalance, startMonth, today: t, months: 6, entries });

    const lowest = months.reduce(
      (low, m) => (m.closingBalance < low.closingBalance ? m : low),
      months[0] ?? { month: startMonth, closingBalance: startingBalance, negative: false },
    );
    const negativeMonths = months
      .filter((m) => m.negative)
      .map((m) => ({ month: m.month, closingBalance: m.closingBalance }));
    const breakdown = {
      invoices: months.reduce((s, m) => s + m.invoices, 0),
      fixed: months.reduce((s, m) => s + m.fixedExpenses, 0),
      debts: months.reduce((s, m) => s + m.debts, 0),
      other: months.reduce((s, m) => s + m.otherExpenses, 0),
    };
    const driverLabels: [keyof typeof breakdown, string][] = [
      ['invoices', 'faturas de cartão'],
      ['fixed', 'despesas fixas'],
      ['debts', 'parcelas de dívidas'],
      ['other', 'outras despesas'],
    ];
    const heaviest = driverLabels.sort((a, b) => breakdown[b[0]] - breakdown[a[0]])[0];

    const fmt = (cents: number) =>
      (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const parts: string[] = [];
    if (negativeMonths.length > 0) {
      parts.push(
        `Atenção: há previsão de saldo negativo em ${negativeMonths.length} dos próximos 6 meses (menor ponto: ${fmt(lowest.closingBalance)} em ${lowest.month}).`,
      );
    } else {
      parts.push(
        `Nos próximos 6 meses o saldo permanece positivo; o menor ponto previsto é ${fmt(lowest.closingBalance)} em ${lowest.month}.`,
      );
    }
    if (heaviest && breakdown[heaviest[0]] > 0) {
      parts.push(
        `O maior peso nas saídas são ${heaviest[1]} (${fmt(breakdown[heaviest[0]])} no período).`,
      );
    }
    const fallback = parts.join(' ');

    if (!ai?.isEnabled()) {
      return {
        source: 'deterministic' as const,
        summary: fallback,
        lowestMonth: { month: lowest.month, closingBalance: lowest.closingBalance },
        negativeMonths,
        breakdown,
      };
    }

    const cacheKey = `${spaceId}:${t}:${includeCardAverage ? 1 : 0}:${propertyWorstCase ? 1 : 0}:${lowest.closingBalance}`;
    const cached = reviewCache.get(cacheKey);
    if (cached) {
      return {
        source: 'ai' as const,
        summary: cached,
        lowestMonth: { month: lowest.month, closingBalance: lowest.closingBalance },
        negativeMonths,
        breakdown,
      };
    }

    const rawAi = await ai.summarizeInsights({
      context: 'Análise curta e prática da projeção financeira dos próximos 6 meses',
      saldoInicial: formatBrlForAi(startingBalance),
      menorMes: { mes: lowest.month, saldo: formatBrlForAi(lowest.closingBalance) },
      mesesNegativos: negativeMonths.length,
      saidasPorTipo: {
        faturasCartao: formatBrlForAi(breakdown.invoices),
        despesasFixas: formatBrlForAi(breakdown.fixed),
        dividas: formatBrlForAi(breakdown.debts),
        outras: formatBrlForAi(breakdown.other),
      },
    });
    const aiText = rawAi ? sanitizeAssistantReply(rawAi) : '';
    if (aiText) reviewCache.set(cacheKey, aiText);

    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      summary: aiText || fallback,
      lowestMonth: { month: lowest.month, closingBalance: lowest.closingBalance },
      negativeMonths,
      breakdown,
    };
  });

  /** Itens previstos que compõem um mês da projeção, com referências para navegação. */
  app.get('/projection/month/:ym', async (request): Promise<ProjectionMonthDetail> => {
    const { spaceId, ym } = projectionMonthParamsSchema.parse(request.params);
    const { includeCardAverage, propertyWorstCase } = projectionMonthQuerySchema.parse(
      request.query,
    );
    const t = today();
    const startMonth = yearMonthOf(t);
    const targetIdx = diffYearMonths(startMonth, ym);
    if (targetIdx < 0) return { month: ym, items: [] };

    const until = endOfMonth(`${ym}-01`);
    const { detailed } = await collectProjectionEntries(db, spaceId, t, until, {
      includeCardAverage: Boolean(includeCardAverage),
      propertyWorstCase: Boolean(propertyWorstCase),
    });
    const items = detailed
      .filter((item) => {
        const origIdx = diffYearMonths(startMonth, yearMonthOf(item.date));
        if (origIdx < 0) return item.kind !== 'income' && targetIdx === 0;
        return origIdx === targetIdx;
      })
      .map((item) => ({
        ...item,
        overdue:
          targetIdx === 0 && item.kind !== 'income' && item.amount > 0 && isPastDue(item.date, t),
      }))
      .sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);

    return { month: ym, items };
  });
}
