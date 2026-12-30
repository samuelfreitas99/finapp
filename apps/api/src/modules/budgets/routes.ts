import {
  addYearMonths,
  daysInMonth,
  parseYearMonth,
  suggestBudgets,
  yearMonthOf,
} from '@finapp/core';
import {
  budgetsQuerySchema,
  budgetSuggestionsSchema,
  spaceItemParamsSchema,
  upsertBudgetBodySchema,
  type BudgetItem,
  type Budgets,
  type BudgetSuggestions,
} from '@finapp/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { budgets, categories } from '../../db/schema';
import { createShortTtlCache, formatBrlForAi } from '../../ai';
import { badRequest, notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { findCategory } from '../categories/routes';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { budgetStatuses, spentByMonth } from './service';

/** Orçamentos por categoria de despesa. @see RN 8 */
export function budgetRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const reviewCache = createShortTtlCache<string>(5 * 60_000);
  app.get('/budgets', async (request): Promise<Budgets> => {
    const spaceId = spaceIdOf(request);
    const query = budgetsQuerySchema.parse(request.query);
    const month = query.month ?? yearMonthOf(today());
    const statuses = await budgetStatuses(db, spaceId, month);
    const cats = statuses.length
      ? await db
          .select()
          .from(categories)
          .where(
            inArray(
              categories.id,
              statuses.map((s) => s.budget.categoryId),
            ),
          )
      : [];
    const catOf = new Map(cats.map((c) => [c.id, c]));
    const items: BudgetItem[] = statuses
      .map(({ budget, progress }) => {
        const cat = catOf.get(budget.categoryId);
        return {
          id: budget.id,
          categoryId: budget.categoryId,
          categoryName: cat?.name ?? 'Categoria',
          categoryColor: cat?.color ?? null,
          categoryIcon: cat?.icon ?? null,
          month: budget.month,
          rollover: budget.rollover,
          limit: progress.limit,
          carry: progress.carry,
          available: progress.available,
          spent: progress.spent,
          remaining: progress.remaining,
          ratio: progress.ratio,
          level: progress.level,
        };
      })
      .sort((a, b) => b.ratio - a.ratio || a.categoryName.localeCompare(b.categoryName, 'pt-BR'));
    const available = items.reduce((s, i) => s + i.available, 0);
    const spent = items.reduce((s, i) => s + i.spent, 0);
    return { month, items, totals: { available, spent, remaining: available - spent } };
  });

  app.get('/budgets/suggestions', async (request): Promise<BudgetSuggestions> => {
    const spaceId = spaceIdOf(request);
    const query = budgetsQuerySchema.parse(request.query);
    const month = query.month ?? yearMonthOf(today());
    const months = [addYearMonths(month, -2), addYearMonths(month, -1), month] as const;

    const [monthlyByCategory, existingBudgets, expenseCategories] = await Promise.all([
      spentByMonth(db, spaceId, months[0], months[2]),
      db
        .select({ categoryId: budgets.categoryId })
        .from(budgets)
        .where(and(eq(budgets.spaceId, spaceId), isNull(budgets.deletedAt))),
      db
        .select({ id: categories.id, name: categories.name })
        .from(categories)
        .where(
          and(
            eq(categories.spaceId, spaceId),
            eq(categories.kind, 'expense'),
            eq(categories.isSystem, false),
            isNull(categories.parentId),
            isNull(categories.archivedAt),
            isNull(categories.deletedAt),
          ),
        ),
    ]);

    const items = suggestBudgets({
      monthlyByCategory,
      months,
      categoryNames: new Map(expenseCategories.map((c) => [c.id, c.name])),
      existingCategoryIds: new Set(existingBudgets.map((b) => b.categoryId)),
    });
    return budgetSuggestionsSchema.parse({ month, items });
  });

  /** Análise sob demanda do ritmo dos orçamentos no mês. */
  app.get('/budgets/ai-review', async (request) => {
    const spaceId = spaceIdOf(request);
    const query = budgetsQuerySchema.parse(request.query);
    const t = today();
    const currentYm = yearMonthOf(t);
    const month = query.month ?? currentYm;
    const statuses = await budgetStatuses(db, spaceId, month);
    const cats = statuses.length
      ? await db
          .select({ id: categories.id, name: categories.name })
          .from(categories)
          .where(
            inArray(
              categories.id,
              statuses.map((s) => s.budget.categoryId),
            ),
          )
      : [];
    const catName = new Map(cats.map((c) => [c.id, c.name]));

    let elapsedRatio = 1;
    if (month > currentYm) elapsedRatio = 0;
    else if (month === currentYm) {
      const { year, month: m } = parseYearMonth(month);
      const day = Number(t.slice(8, 10));
      elapsedRatio = Math.min(1, Math.max(0, day / daysInMonth(year, m)));
    }
    const elapsedPct = Math.round(elapsedRatio * 100);
    const totalAvailable = statuses.reduce((s, x) => s + x.progress.available, 0);
    const totalSpent = statuses.reduce((s, x) => s + x.progress.spent, 0);
    const spentPct = totalAvailable > 0 ? Math.round((totalSpent / totalAvailable) * 100) : 0;

    const exceeded = statuses
      .filter((x) => x.progress.spent > x.progress.available)
      .map((x) => ({
        categoryId: x.budget.categoryId,
        categoryName: catName.get(x.budget.categoryId) ?? 'Categoria',
        spent: x.progress.spent,
        available: x.progress.available,
        overBy: x.progress.spent - x.progress.available,
      }));
    const atRisk = statuses
      .filter(
        (x) => x.progress.spent <= x.progress.available && x.progress.ratio > elapsedRatio + 0.15,
      )
      .map((x) => ({
        categoryId: x.budget.categoryId,
        categoryName: catName.get(x.budget.categoryId) ?? 'Categoria',
        spent: x.progress.spent,
        available: x.progress.available,
        pct: Math.round(x.progress.ratio * 100),
      }));

    const parts: string[] = [];
    if (statuses.length === 0) {
      parts.push('Ainda não há orçamentos cadastrados para este mês.');
    } else {
      parts.push(`Com ${elapsedPct}% do mês decorrido, você já usou ${spentPct}% do total orçado.`);
      if (exceeded.length > 0) {
        parts.push(
          `${exceeded.length} categoria(s) já estouraram o limite (${exceeded.map((e) => e.categoryName).join(', ')}).`,
        );
      }
      if (atRisk.length > 0) {
        parts.push(
          `${atRisk.length} categoria(s) estão acima do ritmo esperado (${atRisk.map((r) => r.categoryName).join(', ')}).`,
        );
      }
      if (exceeded.length === 0 && atRisk.length === 0) {
        parts.push('Todas as categorias seguem em ritmo saudável.');
      }
    }
    const fallback = parts.join(' ');

    if (!ai?.isEnabled() || statuses.length === 0) {
      return {
        source: 'deterministic' as const,
        month,
        summary: fallback,
        elapsedPct,
        spentPct,
        exceeded,
        atRisk,
      };
    }

    const cacheKey = `${spaceId}:${month}:${elapsedPct}:${totalSpent}:${totalAvailable}:${exceeded.length}:${atRisk.length}`;
    const cached = reviewCache.get(cacheKey);
    if (cached) {
      return {
        source: 'ai' as const,
        month,
        summary: cached,
        elapsedPct,
        spentPct,
        exceeded,
        atRisk,
      };
    }

    const rawAi = await ai.summarizeInsights({
      context: 'Análise curta do ritmo de consumo dos orçamentos no mês',
      mes: month,
      mesDecorridoPct: elapsedPct,
      totalConsumidoPct: spentPct,
      totalGasto: formatBrlForAi(totalSpent),
      totalDisponivel: formatBrlForAi(totalAvailable),
      estouradas: exceeded.map((e) => e.categoryName),
      emRiscoDeRitmo: atRisk.map((r) => r.categoryName),
    });
    const aiText = rawAi ? sanitizeAssistantReply(rawAi) : '';
    if (aiText) reviewCache.set(cacheKey, aiText);

    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      month,
      summary: aiText || fallback,
      elapsedPct,
      spentPct,
      exceeded,
      atRisk,
    };
  });

  /** Cria ou atualiza o orçamento da categoria (geral ou de um mês). */
  app.put('/budgets', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = upsertBudgetBodySchema.parse(request.body ?? {});
    const category = await findCategory(db, spaceId, body.categoryId);
    if (category.isSystem || category.kind !== 'expense' || category.archivedAt) {
      throw badRequest('invalid_category', 'Use uma categoria de despesa ativa.');
    }
    if (category.parentId) {
      throw badRequest(
        'invalid_category',
        'O orçamento é da categoria principal (ela já inclui as subcategorias).',
      );
    }
    const month = body.month ?? null;
    const [existing] = await db
      .select()
      .from(budgets)
      .where(
        and(
          eq(budgets.spaceId, spaceId),
          eq(budgets.categoryId, body.categoryId),
          month === null ? isNull(budgets.month) : eq(budgets.month, month),
          isNull(budgets.deletedAt),
        ),
      );
    if (existing) {
      const [row] = await db
        .update(budgets)
        .set({ amount: body.amount, rollover: body.rollover })
        .where(eq(budgets.id, existing.id))
        .returning();
      return row;
    }
    const [row] = await db
      .insert(budgets)
      .values({
        spaceId,
        categoryId: body.categoryId,
        month,
        amount: body.amount,
        rollover: body.rollover,
        createdBy: currentUser(request).id,
      })
      .returning();
    return reply.code(201).send(row);
  });

  app.delete('/budgets/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const [row] = await db
      .update(budgets)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(budgets.id, id), eq(budgets.spaceId, spaceId), isNull(budgets.deletedAt)))
      .returning({ id: budgets.id });
    if (!row) throw notFound('Orçamento');
    return reply.code(204).send();
  });
}
