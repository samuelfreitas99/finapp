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
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { collectProjectionEntries } from './service';

/**
 * Projeção do fluxo de caixa mês a mês (RN 7): parte do saldo atual das contas que somam
 * nos totais e soma os previstos dessas contas (receitas, fixas, parcelas de carnê e
 * demais) e o que falta pagar de cada fatura no vencimento.
 */
export function projectionRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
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
