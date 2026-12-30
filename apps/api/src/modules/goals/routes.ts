import { addYearMonths, goalProgress, yearMonthOf } from '@finapp/core';
import {
  createGoalBodySchema,
  goalDepositBodySchema,
  spaceItemParamsSchema,
  updateGoalBodySchema,
  type Goal,
  type GoalDeposit,
} from '@finapp/shared';
import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../../db/client';
import { accounts, goalDeposits, goals } from '../../db/schema';
import { createShortTtlCache, formatBrlForAi } from '../../ai';
import { badRequest, notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { balancesFor, findAccount } from '../accounts/service';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { totalsByMonth } from '../budgets/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';

type GoalRow = typeof goals.$inferSelect;

/** Quanto cada meta já guardou (soma dos aportes e retiradas). */
async function savedByGoal(db: Db, goalIds: string[]): Promise<Map<string, number>> {
  if (goalIds.length === 0) return new Map();
  const rows = await db
    .select({ goalId: goalDeposits.goalId, total: sql<string>`sum(${goalDeposits.amount})` })
    .from(goalDeposits)
    .where(and(inArray(goalDeposits.goalId, goalIds), isNull(goalDeposits.deletedAt)))
    .groupBy(goalDeposits.goalId);
  return new Map(rows.map((r) => [r.goalId, Math.max(0, Number(r.total))]));
}

async function toGoals(db: Db, spaceId: string, rows: GoalRow[], today: string): Promise<Goal[]> {
  const saved = await savedByGoal(
    db,
    rows.map((r) => r.id),
  );
  const accountIds = [...new Set(rows.flatMap((r) => (r.accountId ? [r.accountId] : [])))];
  const accountRows = accountIds.length
    ? await db
        .select()
        .from(accounts)
        .where(and(eq(accounts.spaceId, spaceId), inArray(accounts.id, accountIds)))
    : [];
  const balances = await balancesFor(db, spaceId, accountRows, today, today);
  const nameOf = new Map(accountRows.map((a) => [a.id, a.name]));
  // Reservado numa conta: o guardado das metas em modo cofrinho (não inclui as que acompanham o saldo).
  const reserved = new Map<string, number>();
  if (accountIds.length) {
    const sameAccount = await db
      .select({
        id: goals.id,
        accountId: goals.accountId,
        trackAccountBalance: goals.trackAccountBalance,
      })
      .from(goals)
      .where(
        and(
          eq(goals.spaceId, spaceId),
          inArray(goals.accountId, accountIds),
          isNull(goals.deletedAt),
          isNull(goals.archivedAt),
        ),
      );
    const manualGoals = sameAccount.filter((g) => !g.trackAccountBalance);
    const all = await savedByGoal(
      db,
      manualGoals.map((g) => g.id),
    );
    for (const g of manualGoals) {
      if (!g.accountId) continue;
      reserved.set(g.accountId, (reserved.get(g.accountId) ?? 0) + (all.get(g.id) ?? 0));
    }
  }
  return rows.map((r) => {
    const accBal = r.accountId ? (balances.get(r.accountId)?.current ?? 0) : null;
    const effectiveSaved =
      r.trackAccountBalance && accBal !== null ? Math.max(0, accBal) : (saved.get(r.id) ?? 0);
    return {
      id: r.id,
      name: r.name,
      targetAmount: r.targetAmount,
      targetDate: r.targetDate,
      accountId: r.accountId,
      accountName: r.accountId ? (nameOf.get(r.accountId) ?? null) : null,
      trackAccountBalance: r.trackAccountBalance,
      accountBalance: accBal,
      reservedInAccount:
        r.accountId && !r.trackAccountBalance ? (reserved.get(r.accountId) ?? 0) : null,
      archived: r.archivedAt !== null,
      ...goalProgress({
        targetAmount: r.targetAmount,
        saved: effectiveSaved,
        targetDate: r.targetDate,
        today,
      }),
    };
  });
}

/** Metas de poupança em estilo cofrinho, com aporte mensal sugerido. @see RN 8 */
export function goalRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const reviewCache = createShortTtlCache<string>(5 * 60_000);
  const find = async (spaceId: string, id: string) => {
    const [row] = await db
      .select()
      .from(goals)
      .where(and(eq(goals.id, id), eq(goals.spaceId, spaceId), isNull(goals.deletedAt)));
    if (!row) throw notFound('Meta');
    return row;
  };
  const one = async (spaceId: string, row: GoalRow) => {
    const [goal] = await toGoals(db, spaceId, [row], today());
    if (!goal) throw new Error('falha ao montar meta');
    return goal;
  };

  app.get('/goals', async (request) => {
    const spaceId = spaceIdOf(request);
    const rows = await db
      .select()
      .from(goals)
      .where(and(eq(goals.spaceId, spaceId), isNull(goals.deletedAt)))
      .orderBy(sql`${goals.archivedAt} asc nulls first`, asc(goals.targetDate), asc(goals.name));
    return { items: await toGoals(db, spaceId, rows, today()) };
  });

  /** Análise sob demanda das metas: aporte mensal necessário vs sobra média dos últimos 3 meses. */
  app.get('/goals/ai-review', async (request) => {
    const spaceId = spaceIdOf(request);
    const t = today();
    const currentYm = yearMonthOf(t);
    const fromYm = addYearMonths(currentYm, -2);
    const [rows, incMap, expMap] = await Promise.all([
      db
        .select()
        .from(goals)
        .where(and(eq(goals.spaceId, spaceId), isNull(goals.deletedAt), isNull(goals.archivedAt)))
        .orderBy(asc(goals.targetDate), asc(goals.name)),
      totalsByMonth(db, spaceId, fromYm, currentYm, 'income'),
      totalsByMonth(db, spaceId, fromYm, currentYm, 'expense'),
    ]);
    const activeGoals = await toGoals(db, spaceId, rows, t);
    const sumMap = (m: Map<string, number> | undefined) =>
      m ? [...m.values()].reduce((s, v) => s + v, 0) : 0;
    const months3 = [fromYm, addYearMonths(currentYm, -1), currentYm];
    const totalIncome3 = months3.reduce((s, ym) => s + sumMap(incMap.get(ym)), 0);
    const totalExpense3 = months3.reduce((s, ym) => s + sumMap(expMap.get(ym)), 0);
    const avgMonthlySurplus = Math.round((totalIncome3 - totalExpense3) / 3);

    const totalTarget = activeGoals.reduce((s, g) => s + g.targetAmount, 0);
    const totalSaved = activeGoals.reduce((s, g) => s + g.saved, 0);
    const totalMonthlySuggested = activeGoals.reduce((s, g) => s + (g.suggestedMonthly ?? 0), 0);
    const feasible = totalMonthlySuggested === 0 || avgMonthlySurplus >= totalMonthlySuggested;

    const fmt = (cents: number) =>
      (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    let fallback: string;
    if (activeGoals.length === 0) {
      fallback = 'Você ainda não tem metas ativas. Crie uma meta para acompanhar seu progresso.';
    } else if (totalMonthlySuggested === 0) {
      fallback = `Você tem ${activeGoals.length} meta(s) ativa(s) com ${fmt(totalSaved)} guardados de ${fmt(totalTarget)}. Defina um prazo para calcular o aporte mensal ideal.`;
    } else if (feasible) {
      fallback = `Suas ${activeGoals.length} meta(s) pedem ${fmt(totalMonthlySuggested)}/mês e sua sobra média recente é ${fmt(avgMonthlySurplus)}/mês: o plano cabe no seu orçamento.`;
    } else {
      fallback = `Suas ${activeGoals.length} meta(s) pedem ${fmt(totalMonthlySuggested)}/mês, acima da sobra média recente de ${fmt(avgMonthlySurplus)}/mês. Considere ajustar algum prazo ou reforçar entradas.`;
    }

    if (!ai?.isEnabled() || activeGoals.length === 0) {
      return {
        source: 'deterministic' as const,
        summary: fallback,
        activeCount: activeGoals.length,
        totalTarget,
        totalSaved,
        totalMonthlySuggested,
        avgMonthlySurplus,
        feasible,
      };
    }

    const cacheKey = `${spaceId}:${currentYm}:${activeGoals.length}:${totalSaved}:${totalMonthlySuggested}:${avgMonthlySurplus}`;
    const cached = reviewCache.get(cacheKey);
    if (cached) {
      return {
        source: 'ai' as const,
        summary: cached,
        activeCount: activeGoals.length,
        totalTarget,
        totalSaved,
        totalMonthlySuggested,
        avgMonthlySurplus,
        feasible,
      };
    }

    const rawAi = await ai.summarizeInsights({
      context: 'Análise curta de viabilidade das metas financeiras',
      metasAtivas: activeGoals.length,
      totalAlvo: formatBrlForAi(totalTarget),
      totalGuardado: formatBrlForAi(totalSaved),
      aporteMensalSugerido: formatBrlForAi(totalMonthlySuggested),
      sobraMediaMensal: formatBrlForAi(avgMonthlySurplus),
      cabeNoOrcamento: feasible,
    });
    const aiText = rawAi ? sanitizeAssistantReply(rawAi) : '';
    if (aiText) reviewCache.set(cacheKey, aiText);

    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      summary: aiText || fallback,
      activeCount: activeGoals.length,
      totalTarget,
      totalSaved,
      totalMonthlySuggested,
      avgMonthlySurplus,
      feasible,
    };
  });

  app.post('/goals', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = createGoalBodySchema.parse(request.body ?? {});
    if (body.trackAccountBalance && !body.accountId) {
      throw badRequest(
        'goal_missing_account',
        'Escolha a caixinha ou conta cujo saldo esta meta deve acompanhar.',
      );
    }
    if (body.accountId) await findAccount(db, spaceId, body.accountId);
    const userId = currentUser(request).id;
    const row = await db.transaction(async (tx) => {
      const [g] = await tx
        .insert(goals)
        .values({
          spaceId,
          name: body.name,
          targetAmount: body.targetAmount,
          targetDate: body.targetDate ?? null,
          accountId: body.accountId ?? null,
          trackAccountBalance: body.trackAccountBalance,
          createdBy: userId,
        })
        .returning();
      if (!g) throw new Error('falha ao criar meta');
      if (!body.trackAccountBalance && body.savedAmount > 0) {
        await tx.insert(goalDeposits).values({
          spaceId,
          goalId: g.id,
          amount: body.savedAmount,
          date: today(),
          note: 'Valor inicial',
          createdBy: userId,
        });
      }
      return g;
    });
    return reply.code(201).send(await one(spaceId, row));
  });

  app.patch('/goals/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = updateGoalBodySchema.parse(request.body ?? {});
    const current = await find(spaceId, id);
    if (body.accountId) await findAccount(db, spaceId, body.accountId);
    const nextAccountId = body.accountId !== undefined ? body.accountId : current.accountId;
    const nextTrack =
      body.trackAccountBalance !== undefined
        ? body.trackAccountBalance
        : current.trackAccountBalance;
    if (nextTrack && !nextAccountId) {
      throw badRequest(
        'goal_missing_account',
        'Escolha a caixinha ou conta cujo saldo esta meta deve acompanhar.',
      );
    }
    const set: Partial<typeof goals.$inferInsert> = {};
    if (body.name !== undefined) set.name = body.name;
    if (body.targetAmount !== undefined) set.targetAmount = body.targetAmount;
    if (body.targetDate !== undefined) set.targetDate = body.targetDate;
    if (body.accountId !== undefined) set.accountId = body.accountId;
    if (body.trackAccountBalance !== undefined) set.trackAccountBalance = body.trackAccountBalance;
    if (body.archived !== undefined) set.archivedAt = body.archived ? new Date() : null;
    if (Object.keys(set).length === 0) return one(spaceId, current);
    const [row] = await db.update(goals).set(set).where(eq(goals.id, id)).returning();
    if (!row) throw new Error('falha ao atualizar meta');
    return one(spaceId, row);
  });

  /** Guarda (valor positivo) ou retira (negativo) do cofrinho da meta. */
  app.post('/goals/:id/deposit', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = goalDepositBodySchema.parse(request.body ?? {});
    const current = await find(spaceId, id);
    if (current.archivedAt)
      throw badRequest('goal_archived', 'A meta está arquivada. Reabra para mexer.');
    if (current.trackAccountBalance) {
      throw badRequest(
        'goal_tracks_account',
        'Esta meta acompanha o saldo da caixinha: faça uma transferência em Contas para guardar ou resgatar.',
      );
    }
    const saved = (await savedByGoal(db, [id])).get(id) ?? 0;
    if (saved + body.amount < 0) {
      throw badRequest('goal_negative', 'A retirada é maior que o valor guardado.');
    }
    await db.insert(goalDeposits).values({
      spaceId,
      goalId: id,
      amount: body.amount,
      date: body.date ?? today(),
      note: body.note ?? null,
      createdBy: currentUser(request).id,
    });
    return one(spaceId, current);
  });

  app.get('/goals/:id/deposits', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    await find(spaceId, id);
    const rows = await db
      .select()
      .from(goalDeposits)
      .where(and(eq(goalDeposits.goalId, id), isNull(goalDeposits.deletedAt)))
      .orderBy(desc(goalDeposits.date), desc(goalDeposits.id));
    const items: GoalDeposit[] = rows.map((r) => ({
      id: r.id,
      amount: r.amount,
      date: r.date,
      note: r.note,
    }));
    return { items };
  });

  /** Desfaz um aporte ou retirada (exclusão lógica), sem deixar o cofrinho negativo. */
  app.delete('/goals/:id/deposits/:depositId', async (request, reply) => {
    const { spaceId, id, depositId } = z
      .object({ spaceId: z.uuid(), id: z.uuid(), depositId: z.uuid() })
      .parse(request.params);
    await find(spaceId, id);
    const [dep] = await db
      .select()
      .from(goalDeposits)
      .where(
        and(
          eq(goalDeposits.id, depositId),
          eq(goalDeposits.goalId, id),
          isNull(goalDeposits.deletedAt),
        ),
      );
    if (!dep) throw notFound('Aporte');
    const saved = (await savedByGoal(db, [id])).get(id) ?? 0;
    if (saved - dep.amount < 0) {
      throw badRequest('goal_negative', 'Desfazer esse aporte deixaria o cofrinho negativo.');
    }
    await db
      .update(goalDeposits)
      .set({ deletedAt: new Date() })
      .where(eq(goalDeposits.id, depositId));
    return reply.code(204).send();
  });

  app.delete('/goals/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    await find(spaceId, id);
    await db.update(goals).set({ deletedAt: new Date() }).where(eq(goals.id, id));
    return reply.code(204).send();
  });
}
