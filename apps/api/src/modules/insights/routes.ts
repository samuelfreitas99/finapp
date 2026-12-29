import {
  insightsQuerySchema,
  insightsResponseSchema,
  simulateScenarioBodySchema,
  simulateScenarioResponseSchema,
  type InsightsResponse,
  type SimulateScenarioResponse,
} from '@finapp/shared';
import type { FastifyInstance } from 'fastify';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { computeSpaceInsights, runSpaceSimulation } from './service';

/**
 * Reconhecimento de recorrências variáveis, análise comportamental e simulações "E se..." (15.5).
 * Todos os cálculos vêm do core determinístico; a IA entra só para resumo opcional em texto.
 */
export function insightRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  app.get('/insights', async (request): Promise<InsightsResponse> => {
    const spaceId = spaceIdOf(request);
    const query = insightsQuerySchema.parse(request.query);
    const data = await computeSpaceInsights(db, spaceId, today());

    let narrative: string | null = null;
    if (query.narrative === 'true' && ai?.isEnabled()) {
      narrative = await ai.summarizeInsights({
        month: data.month,
        currentIncomeReais: (data.currentIncome / 100).toFixed(2),
        currentExpenseReais: (data.currentExpense / 100).toFixed(2),
        incomeCommitmentPct: data.behavior.incomeCommitmentPct,
        categorySpikes: data.behavior.categorySpikes.slice(0, 3),
        recurringIncreases: data.behavior.recurringIncreases.slice(0, 3),
        detectedRecurrencesCount: data.recurringPatterns.length,
      });
    }

    return insightsResponseSchema.parse({ ...data, narrative });
  });

  app.post('/insights/simulate', async (request): Promise<SimulateScenarioResponse> => {
    const spaceId = spaceIdOf(request);
    const body = simulateScenarioBodySchema.parse(request.body ?? {});
    const sim = await runSpaceSimulation(db, spaceId, today(), body.months, {
      label: body.label,
      monthlyExpenseDelta: body.monthlyExpenseDelta,
      monthlyIncomeDelta: body.monthlyIncomeDelta,
      oneTimeExpense: body.oneTimeExpense,
      ...(body.oneTimeMonth ? { oneTimeMonth: body.oneTimeMonth } : {}),
    });
    return simulateScenarioResponseSchema.parse(sim);
  });
}
