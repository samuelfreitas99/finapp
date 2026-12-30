import {
  insightsQuerySchema,
  insightsResponseSchema,
  simulateScenarioBodySchema,
  simulateScenarioResponseSchema,
  type InsightsResponse,
  type SimulateScenarioResponse,
} from '@finapp/shared';
import type { FastifyInstance } from 'fastify';
import { createShortTtlCache, formatBrlForAi } from '../../ai';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { computeSpaceInsights, runSpaceSimulation } from './service';

/**
 * Reconhecimento de recorrências variáveis, análise comportamental e simulações "E se..." (15.5).
 * Todos os cálculos vêm do core determinístico; a IA entra só para resumo opcional em texto.
 */
export function insightRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const narrativeCache = createShortTtlCache<string>(5 * 60_000);

  app.get('/insights', async (request): Promise<InsightsResponse> => {
    const spaceId = spaceIdOf(request);
    const query = insightsQuerySchema.parse(request.query);
    const data = await computeSpaceInsights(db, spaceId, today());

    let narrative: string | null = null;
    if (query.narrative === 'true' && ai?.isEnabled()) {
      const payload = {
        mes: data.month,
        receitaAtual: formatBrlForAi(data.currentIncome),
        despesaAtual: formatBrlForAi(data.currentExpense),
        comprometimentoRendaPct: data.behavior.incomeCommitmentPct,
        picosCategoria: data.behavior.categorySpikes.slice(0, 3).map((s) => ({
          categoria: s.categoryName,
          aumentoPct: s.increasePct,
          valorAtual: formatBrlForAi(s.currentAmount),
          mediaAnterior: formatBrlForAi(s.averagePrevious),
        })),
        aumentosRecorrentes: data.behavior.recurringIncreases.slice(0, 3).map((r) => ({
          descricao: r.description,
          aumentoPct: r.increasePct,
          mediaAnterior: formatBrlForAi(r.previousAverage),
          ultimoValor: formatBrlForAi(r.lastAmount),
        })),
        recorrenciasDetectadas: data.recurringPatterns.length,
      };
      const cacheKey = `${spaceId}:${JSON.stringify(payload)}`;
      const cached = narrativeCache.get(cacheKey);
      if (cached) {
        narrative = cached;
      } else {
        const raw = await ai.summarizeInsights(payload);
        const sanitized = raw ? sanitizeAssistantReply(raw) : '';
        if (sanitized) {
          narrative = sanitized;
          narrativeCache.set(cacheKey, sanitized);
        }
      }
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
