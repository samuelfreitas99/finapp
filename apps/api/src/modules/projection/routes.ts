import { addYearMonths, endOfMonth, projectCashFlow, yearMonthOf } from '@finapp/core';
import { projectionQuerySchema, type Projection } from '@finapp/shared';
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
    const { months } = projectionQuerySchema.parse(request.query);
    const t = today();
    const startMonth = yearMonthOf(t);
    const lastMonth = addYearMonths(startMonth, months - 1);
    const until = endOfMonth(`${lastMonth}-01`);

    const { startingBalance, entries } = await collectProjectionEntries(db, spaceId, t, until);

    return {
      today: t,
      startingBalance,
      months: projectCashFlow({ startingBalance, startMonth, today: t, months, entries }),
    };
  });
}
