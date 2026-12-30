import {
  accountInstallments,
  addYearMonths,
  anticipateInstallments,
  cancelPlan,
  cardInstallments,
  compareDates,
  diffYearMonths,
  invoicePeriod,
  nationalHolidayDates,
  parseISODate,
  planSummary,
  replanCardInstallments,
  yearMonthOf,
  type Installment,
  type InstallmentInvoiceStatus,
  type ISODate,
} from '@finapp/core';
import {
  anticipateBodySchema,
  cancelPlanBodySchema,
  installmentPlanBodySchema,
  listInstallmentPlansQuerySchema,
  spaceItemParamsSchema,
  updateInstallmentPlanBodySchema,
  updateInstallmentPlanQuerySchema,
  type InstallmentPlan,
  type InstallmentPlanDetail,
  type InstallmentPreview,
  type UpdateInstallmentPlanPreview,
} from '@finapp/shared';
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { creditCards, installmentPlans, invoices, transactions } from '../../db/schema';
import type { DbExecutor } from '../../db/seed';
import { badRequest, notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { createShortTtlCache, formatBrlForAi } from '../../ai';
import { accountForEntry } from '../accounts/service';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import {
  cardConfig,
  cardForEntry,
  cardLedger,
  ensureInvoice,
  findCard,
  type CardLedger,
  type CardRow,
} from '../cards/service';
import { categoryForEntry } from '../categories/routes';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { enrichTransactions, type TransactionRow } from '../transactions/service';

type PlanBody = z.output<typeof installmentPlanBodySchema>;
type PlanRow = typeof installmentPlans.$inferSelect;

const label = (description: string, k: number, n: number) => `${description} (${k}/${n})`;

/**
 * Compras parceladas no cartão e fora dele (carnê/boleto): prévia, criação, painel,
 * antecipação e cancelamento.
 * @see docs/api.md › Faturas e parcelamentos, RN 5
 */
export function installmentRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const reviewCache = createShortTtlCache<string>(5 * 60_000);
  /** Gera as parcelas pela regra do core (sem gravar). */
  const generate = async (
    tx: DbExecutor,
    spaceId: string,
    body: PlanBody,
  ): Promise<{ card: CardRow | null; items: Installment[]; total: number; firstDate: ISODate }> => {
    const amounts = {
      ...(body.totalAmount !== undefined ? { totalAmount: body.totalAmount } : {}),
      ...(body.installmentAmount !== undefined
        ? { installmentAmount: body.installmentAmount }
        : {}),
      installments: body.installments,
      startInstallment: body.startInstallment,
    };
    const total = body.totalAmount ?? (body.installmentAmount ?? 0) * body.installments;
    if (body.cardId) {
      const card = await cardForEntry(tx, spaceId, body.cardId);
      const rows = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.cardId, card.id), isNull(invoices.deletedAt)));
      const byMonth = new Map(rows.map((r) => [r.referenceMonth, r]));
      const overrides = (ym: string) => {
        const r = byMonth.get(ym);
        return r ? { closingDate: r.closingDateOverride, dueDate: r.dueDateOverride } : undefined;
      };
      const items = cardInstallments({
        ...amounts,
        card: cardConfig(card),
        ...(body.firstDate ? { firstDate: body.firstDate } : {}),
        ...(body.anchorInvoiceMonth ? { anchorInvoiceMonth: body.anchorInvoiceMonth } : {}),
        currentDate: today(),
        overrides,
      });
      const firstDate: ISODate =
        body.firstDate ??
        invoicePeriod(
          cardConfig(card),
          addYearMonths(body.anchorInvoiceMonth as string, -(body.startInstallment - 1)),
          overrides,
        ).end;
      return { card, items, total, firstDate };
    }
    const firstDue = body.firstDueDate as ISODate;
    const year = parseISODate(firstDue).year;
    const items = accountInstallments({
      ...amounts,
      firstDueDate: firstDue,
      adjust: body.adjust,
      holidays: nationalHolidayDates(year, year + Math.ceil(body.installments / 12) + 1),
    });
    return { card: null, items, total, firstDate: body.firstDate ?? firstDue };
  };

  app.post('/installment-plans/preview', async (request): Promise<InstallmentPreview> => {
    const spaceId = spaceIdOf(request);
    const body = installmentPlanBodySchema.parse(request.body ?? {});
    const { items, total } = await generate(db, spaceId, body);
    return {
      totalAmount: total,
      installments: body.installments,
      items: items.map((i) => ({
        number: i.number,
        amount: i.amount,
        date: i.date,
        invoiceMonth: i.invoiceMonth ?? null,
      })),
    };
  });

  app.post('/installment-plans', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = installmentPlanBodySchema.parse(request.body ?? {});
    const userId = currentUser(request).id;
    const t = today();
    const planId = await db.transaction(async (tx) => {
      const { card, items, total, firstDate } = await generate(tx, spaceId, body);
      if (body.accountId) await accountForEntry(tx, spaceId, body.accountId, items[0]?.date ?? t);
      if (body.categoryId) await categoryForEntry(tx, spaceId, body.categoryId, 'expense');
      const [plan] = await tx
        .insert(installmentPlans)
        .values({
          spaceId,
          createdBy: userId,
          description: body.description,
          totalAmount: total,
          installments: body.installments,
          firstDate,
          firstDueDate: body.firstDueDate ?? null,
          cardId: body.cardId ?? null,
          accountId: body.accountId ?? null,
          categoryId: body.categoryId ?? null,
          interestAmount: body.interestAmount,
          startInstallment: body.startInstallment,
        })
        .returning();
      if (!plan) throw new Error('falha ao criar parcelamento');
      for (const i of items) {
        const invoiceId =
          card && i.invoiceMonth
            ? (await ensureInvoice(tx, card, i.invoiceMonth, userId)).id
            : null;
        // No cartão a parcela "acontece" na fatura; na conta, é um vencimento a pagar.
        const settled = card ? compareDates(i.date, t) <= 0 : false;
        await tx.insert(transactions).values({
          spaceId,
          createdBy: userId,
          type: 'expense',
          status: settled ? 'settled' : 'planned',
          amount: i.amount,
          date: i.date,
          description: label(body.description, i.number, body.installments),
          accountId: card ? null : (body.accountId ?? null),
          cardId: card?.id ?? null,
          invoiceId,
          categoryId: body.categoryId ?? null,
          paymentMethod: card ? 'credit' : 'boleto',
          installmentPlanId: plan.id,
          installmentNumber: i.number,
          settledAt: settled ? new Date() : null,
        });
      }
      return plan.id;
    });
    return reply.code(201).send(await detail(spaceId, planId));
  });

  /** Parcelas do plano com o status da fatura (cartão) ou do lançamento (conta). */
  const planState = async (
    plan: PlanRow,
    cache?: {
      entriesByPlan?: Map<string, TransactionRow[]>;
      ledgersByCard?: Map<string, CardLedger>;
    },
  ) => {
    const entries =
      cache?.entriesByPlan?.get(plan.id) ??
      (await db
        .select()
        .from(transactions)
        .where(and(eq(transactions.installmentPlanId, plan.id), isNull(transactions.deletedAt)))
        .orderBy(asc(transactions.installmentNumber)));
    const statusOf = new Map<string, InstallmentInvoiceStatus>();
    const monthOf = new Map<string, string>();
    let openMonth: string | null = null;
    if (plan.cardId) {
      let ledger = cache?.ledgersByCard?.get(plan.cardId);
      if (!ledger) {
        const card = await findCard(db, plan.spaceId, plan.cardId);
        ledger = await cardLedger(db, card, today());
        cache?.ledgersByCard?.set(plan.cardId, ledger);
      }
      openMonth = ledger.currentMonth;
      const byId = new Map<string, string>();
      const statusByMonth = new Map<string, InstallmentInvoiceStatus>();
      for (const r of ledger.rows) {
        statusByMonth.set(r.referenceMonth, r.status);
        if (r.invoice) byId.set(r.invoice.id, r.referenceMonth);
      }
      const missingInvoiceIds = [
        ...new Set(
          entries
            .map((e) => e.invoiceId)
            .filter((id): id is string => Boolean(id && !byId.has(id))),
        ),
      ];
      if (missingInvoiceIds.length > 0) {
        const extraRows = await db
          .select({ id: invoices.id, referenceMonth: invoices.referenceMonth })
          .from(invoices)
          .where(inArray(invoices.id, missingInvoiceIds));
        for (const r of extraRows) byId.set(r.id, r.referenceMonth);
      }
      for (const e of entries) {
        const month = e.invoiceId ? byId.get(e.invoiceId) : undefined;
        if (!month) continue;
        monthOf.set(e.id, month);
        statusOf.set(
          e.id,
          diffYearMonths(ledger.currentMonth, month) > 0
            ? 'future'
            : (statusByMonth.get(month) ?? 'future'),
        );
      }
    } else {
      for (const e of entries) statusOf.set(e.id, e.status === 'settled' ? 'paid' : 'open');
    }
    return { entries, statusOf, monthOf, openMonth };
  };

  const toPlan = async (
    plan: PlanRow,
    opts?: {
      entriesByPlan?: Map<string, TransactionRow[]>;
      ledgersByCard?: Map<string, CardLedger>;
      deferStatusUpdate?: { finished: string[]; active: string[] };
    },
  ): Promise<{ plan: InstallmentPlan; entries: TransactionRow[] }> => {
    const { entries, statusOf, monthOf } = await planState(plan, opts);
    const summary = planSummary(
      entries.map((e) => ({ amount: e.amount, invoiceStatus: statusOf.get(e.id) ?? 'future' })),
    );
    let status = plan.status;
    if (status !== 'cancelled') {
      status = entries.length > 0 && summary.remainingCount === 0 ? 'finished' : 'active';
      if (status !== plan.status) {
        if (opts?.deferStatusUpdate) {
          if (status === 'finished') opts.deferStatusUpdate.finished.push(plan.id);
          else opts.deferStatusUpdate.active.push(plan.id);
        } else {
          await db.update(installmentPlans).set({ status }).where(eq(installmentPlans.id, plan.id));
        }
      }
    }
    const next = entries.find((e) => statusOf.get(e.id) !== 'paid');
    const result: InstallmentPlan = {
      id: plan.id,
      description: plan.description,
      cardId: plan.cardId,
      accountId: plan.accountId,
      categoryId: plan.categoryId,
      totalAmount: plan.totalAmount,
      installments: plan.installments,
      startInstallment: plan.startInstallment,
      firstDate: plan.firstDate,
      firstDueDate: plan.firstDueDate,
      interestAmount: plan.interestAmount,
      status,
      summary,
      next:
        next && status === 'active'
          ? {
              number: next.installmentNumber ?? 0,
              amount: next.amount,
              date: next.date,
              invoiceMonth: monthOf.get(next.id) ?? null,
            }
          : null,
    };
    return { plan: result, entries };
  };

  const findPlan = async (spaceId: string, id: string) => {
    const [plan] = await db
      .select()
      .from(installmentPlans)
      .where(
        and(
          eq(installmentPlans.id, id),
          eq(installmentPlans.spaceId, spaceId),
          isNull(installmentPlans.deletedAt),
        ),
      );
    if (!plan) throw notFound('Parcelamento');
    return plan;
  };

  const detail = async (spaceId: string, id: string): Promise<InstallmentPlanDetail> => {
    const { plan, entries } = await toPlan(await findPlan(spaceId, id));
    return { ...plan, entries: await enrichTransactions(db, entries) };
  };

  app.get('/installment-plans', async (request) => {
    const spaceId = spaceIdOf(request);
    const query = listInstallmentPlansQuerySchema.parse(request.query);
    const rows = await db
      .select()
      .from(installmentPlans)
      .where(
        and(
          eq(installmentPlans.spaceId, spaceId),
          isNull(installmentPlans.deletedAt),
          query.cardId ? eq(installmentPlans.cardId, query.cardId) : undefined,
        ),
      )
      .orderBy(desc(installmentPlans.firstDate), desc(installmentPlans.id));
    if (rows.length === 0) return { items: [] };

    const planIds = rows.map((r) => r.id);
    const cardIds = [
      ...new Set(rows.map((r) => r.cardId).filter((id): id is string => Boolean(id))),
    ];
    const t = today();

    const [allEntries, cardRows] = await Promise.all([
      db
        .select()
        .from(transactions)
        .where(
          and(inArray(transactions.installmentPlanId, planIds), isNull(transactions.deletedAt)),
        )
        .orderBy(asc(transactions.installmentNumber)),
      cardIds.length
        ? db
            .select()
            .from(creditCards)
            .where(
              and(
                eq(creditCards.spaceId, spaceId),
                inArray(creditCards.id, cardIds),
                isNull(creditCards.deletedAt),
              ),
            )
        : Promise.resolve([]),
    ]);

    const entriesByPlan = new Map<string, TransactionRow[]>();
    for (const entry of allEntries) {
      if (!entry.installmentPlanId) continue;
      const list = entriesByPlan.get(entry.installmentPlanId);
      if (list) list.push(entry);
      else entriesByPlan.set(entry.installmentPlanId, [entry]);
    }

    const ledgers = await Promise.all(cardRows.map((c) => cardLedger(db, c, t)));
    const ledgersByCard = new Map<string, CardLedger>();
    cardRows.forEach((c, idx) => {
      const l = ledgers[idx];
      if (l) ledgersByCard.set(c.id, l);
    });

    const deferStatusUpdate = { finished: [] as string[], active: [] as string[] };
    const plans = await Promise.all(
      rows.map(
        async (r) => (await toPlan(r, { entriesByPlan, ledgersByCard, deferStatusUpdate })).plan,
      ),
    );
    const statusUpdates: Promise<unknown>[] = [];
    if (deferStatusUpdate.finished.length > 0) {
      statusUpdates.push(
        db
          .update(installmentPlans)
          .set({ status: 'finished' })
          .where(inArray(installmentPlans.id, deferStatusUpdate.finished)),
      );
    }
    if (deferStatusUpdate.active.length > 0) {
      statusUpdates.push(
        db
          .update(installmentPlans)
          .set({ status: 'active' })
          .where(inArray(installmentPlans.id, deferStatusUpdate.active)),
      );
    }
    if (statusUpdates.length > 0) await Promise.all(statusUpdates);

    return { items: plans.filter((p) => !query.status || p.status === query.status) };
  });

  /** Análise sob demanda dos parcelamentos ativos: peso mensal, próximos meses e o que termina logo. */
  app.get('/installment-plans/ai-review', async (request) => {
    const spaceId = spaceIdOf(request);
    const t = today();
    const currentYm = yearMonthOf(t);
    const rows = await db
      .select()
      .from(installmentPlans)
      .where(
        and(
          eq(installmentPlans.spaceId, spaceId),
          eq(installmentPlans.status, 'active'),
          isNull(installmentPlans.deletedAt),
        ),
      )
      .orderBy(desc(installmentPlans.firstDate));

    const nextMonthsKeys = [
      addYearMonths(currentYm, 1),
      addYearMonths(currentYm, 2),
      addYearMonths(currentYm, 3),
    ];
    const monthTotals = new Map<string, number>([
      [currentYm, 0],
      ...nextMonthsKeys.map((m): [string, number] => [m, 0]),
    ]);

    if (rows.length === 0) {
      return {
        source: 'deterministic' as const,
        summary: 'Você não tem parcelamentos ativos no momento.',
        currentMonthTotal: 0,
        nextMonths: nextMonthsKeys.map((month) => ({ month, amount: 0 })),
        endingSoon: [],
        freedMonthlyAfterEndingSoon: 0,
        largestActive: null,
      };
    }

    const planIds = rows.map((r) => r.id);
    const cardIds = [
      ...new Set(rows.map((r) => r.cardId).filter((id): id is string => Boolean(id))),
    ];
    const [allEntries, cardRows] = await Promise.all([
      db
        .select()
        .from(transactions)
        .where(
          and(inArray(transactions.installmentPlanId, planIds), isNull(transactions.deletedAt)),
        )
        .orderBy(asc(transactions.installmentNumber)),
      cardIds.length
        ? db
            .select()
            .from(creditCards)
            .where(
              and(
                eq(creditCards.spaceId, spaceId),
                inArray(creditCards.id, cardIds),
                isNull(creditCards.deletedAt),
              ),
            )
        : Promise.resolve([]),
    ]);

    const entriesByPlan = new Map<string, TransactionRow[]>();
    for (const e of allEntries) {
      if (!e.installmentPlanId) continue;
      const list = entriesByPlan.get(e.installmentPlanId);
      if (list) list.push(e);
      else entriesByPlan.set(e.installmentPlanId, [e]);
    }

    const ledgers = await Promise.all(cardRows.map((c) => cardLedger(db, c, t)));
    const ledgersByCard = new Map<string, CardLedger>();
    cardRows.forEach((c, idx) => {
      const l = ledgers[idx];
      if (l) ledgersByCard.set(c.id, l);
    });

    const activePlans = (
      await Promise.all(
        rows.map(async (r) => (await toPlan(r, { entriesByPlan, ledgersByCard })).plan),
      )
    ).filter((p) => p.status === 'active');

    for (const plan of activePlans) {
      const entries = entriesByPlan.get(plan.id) ?? [];
      const cardLedgerData = plan.cardId ? ledgersByCard.get(plan.cardId) : undefined;
      for (const e of entries) {
        let ym: string | null;
        if (plan.cardId && e.invoiceId && cardLedgerData) {
          const invRow = cardLedgerData.rows.find((row) => row.invoice?.id === e.invoiceId);
          ym = invRow?.referenceMonth ?? null;
        } else {
          ym = yearMonthOf(e.date);
        }
        if (ym && monthTotals.has(ym)) {
          monthTotals.set(ym, (monthTotals.get(ym) ?? 0) + e.amount);
        }
      }
    }

    const currentMonthTotal = monthTotals.get(currentYm) ?? 0;
    const nextMonths = nextMonthsKeys.map((month) => ({
      month,
      amount: monthTotals.get(month) ?? 0,
    }));
    const endingSoon = activePlans
      .filter((p) => p.summary.remainingCount > 0 && p.summary.remainingCount <= 2)
      .map((p) => ({
        id: p.id,
        description: p.description,
        remainingCount: p.summary.remainingCount,
        installmentAmount: p.next?.amount ?? 0,
      }))
      .sort((a, b) => a.remainingCount - b.remainingCount);
    const freedMonthlyAfterEndingSoon = endingSoon.reduce((s, p) => s + p.installmentAmount, 0);
    const largest = activePlans
      .filter((p) => p.next !== null)
      .sort((a, b) => (b.next?.amount ?? 0) - (a.next?.amount ?? 0))[0];
    const largestActive = largest?.next
      ? {
          id: largest.id,
          description: largest.description,
          amount: largest.next.amount,
          remainingCount: largest.summary.remainingCount,
        }
      : null;

    const fmt = (cents: number) =>
      (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    const summaryParts = [
      `Você tem ${activePlans.length} parcelamento(s) ativo(s) somando ${fmt(currentMonthTotal)} neste mês.`,
    ];
    if (endingSoon.length > 0) {
      summaryParts.push(
        `${endingSoon.length} termina(m) em até 2 parcelas, liberando cerca de ${fmt(freedMonthlyAfterEndingSoon)}/mês.`,
      );
    }
    if (largestActive) {
      summaryParts.push(
        `A maior parcela atual é "${largestActive.description}" (${fmt(largestActive.amount)}).`,
      );
    }
    const fallback = summaryParts.join(' ');

    if (!ai?.isEnabled()) {
      return {
        source: 'deterministic' as const,
        summary: fallback,
        currentMonthTotal,
        nextMonths,
        endingSoon,
        freedMonthlyAfterEndingSoon,
        largestActive,
      };
    }

    const cacheKey = `${spaceId}:${currentYm}:${activePlans.length}:${currentMonthTotal}:${freedMonthlyAfterEndingSoon}`;
    const cached = reviewCache.get(cacheKey);
    if (cached) {
      return {
        source: 'ai' as const,
        summary: cached,
        currentMonthTotal,
        nextMonths,
        endingSoon,
        freedMonthlyAfterEndingSoon,
        largestActive,
      };
    }

    const rawAi = await ai.summarizeInsights({
      context: 'Análise curta e prática dos parcelamentos ativos do usuário',
      ativos: activePlans.length,
      totalMesAtual: formatBrlForAi(currentMonthTotal),
      proximosMeses: nextMonths.map((m) => ({ mes: m.month, total: formatBrlForAi(m.amount) })),
      terminandoLogo: endingSoon.length,
      folgaMensalLiberada: formatBrlForAi(freedMonthlyAfterEndingSoon),
      maiorParcela: largestActive
        ? {
            descricao: largestActive.description,
            valor: formatBrlForAi(largestActive.amount),
            restantes: largestActive.remainingCount,
          }
        : null,
    });
    const aiText = rawAi ? sanitizeAssistantReply(rawAi) : '';
    if (aiText) reviewCache.set(cacheKey, aiText);

    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      summary: aiText || fallback,
      currentMonthTotal,
      nextMonths,
      endingSoon,
      freedMonthlyAfterEndingSoon,
      largestActive,
    };
  });

  app.get('/installment-plans/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    return detail(spaceId, id);
  });

  /**
   * Antecipa as últimas `count` parcelas para a fatura aberta (só no cartão). O desconto
   * vira estorno "Desconto antecipação" na mesma fatura.
   * @see RN 5.5
   */
  app.post('/installment-plans/:id/anticipate', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = anticipateBodySchema.parse(request.body ?? {});
    const plan = await findPlan(spaceId, id);
    if (!plan.cardId) {
      throw badRequest('not_a_card_plan', 'Só parcelamentos no cartão podem ser antecipados.');
    }
    if (plan.status === 'cancelled') throw badRequest('plan_cancelled', 'Parcelamento cancelado.');
    const { entries, statusOf, monthOf, openMonth } = await planState(plan);
    if (!openMonth) throw new Error('fatura aberta não encontrada');
    const planned = entries
      .filter((e) => monthOf.has(e.id))
      .map((e) => ({
        number: e.installmentNumber ?? 0,
        amount: e.amount,
        invoiceMonth: monthOf.get(e.id) as string,
        invoiceStatus: statusOf.get(e.id) ?? 'future',
      }));
    let result;
    try {
      result = anticipateInstallments(planned, body.count, openMonth, body.discount);
    } catch (err) {
      throw badRequest('invalid_anticipation', (err as Error).message);
    }
    const card = await findCard(db, spaceId, plan.cardId);
    const userId = currentUser(request).id;
    const moved = new Set(result.moved.map((m) => m.number));
    await db.transaction(async (tx) => {
      const open = await ensureInvoice(tx, card, openMonth, userId);
      const t = today();
      const now = new Date();
      const ids = entries
        .filter((e) => e.installmentNumber !== null && moved.has(e.installmentNumber))
        .map((e) => e.id);
      await tx
        .update(transactions)
        .set({
          invoiceId: open.id,
          anticipated: true,
          date: t,
          status: 'settled',
          settledAt: now,
        })
        .where(inArray(transactions.id, ids));
      if (result.discount > 0) {
        await tx.insert(transactions).values({
          spaceId,
          createdBy: userId,
          type: 'income',
          status: 'settled',
          amount: result.discount,
          date: t,
          description: `Desconto antecipação: ${plan.description}`,
          cardId: card.id,
          invoiceId: open.id,
          categoryId: plan.categoryId,
          paymentMethod: 'credit',
          settledAt: now,
        });
      }
    });
    return { ...(await detail(spaceId, id)), discount: result.discount, moved: result.moved };
  });

  /**
   * Cancela/devolve: parcelas em faturas abertas ou futuras são apagadas; as já faturadas
   * viram estorno na fatura aberta se o banco devolver. Fora do cartão, apaga as parcelas
   * ainda não pagas.
   * @see RN 5.4
   */
  app.post('/installment-plans/:id/cancel', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = cancelPlanBodySchema.parse(request.body ?? {});
    const plan = await findPlan(spaceId, id);
    if (plan.status === 'cancelled')
      throw badRequest('plan_cancelled', 'Parcelamento já cancelado.');
    const { entries, statusOf, openMonth } = await planState(plan);
    const userId = currentUser(request).id;
    const now = new Date();
    await db.transaction(async (tx) => {
      if (plan.cardId && openMonth) {
        const { cancel, refundAmount } = cancelPlan(
          entries.map((e) => ({
            number: e.installmentNumber ?? 0,
            amount: e.amount,
            invoiceMonth: '',
            invoiceStatus: statusOf.get(e.id) ?? 'future',
          })),
          { refundBilled: body.refundBilled },
        );
        const ids = entries
          .filter((e) => e.installmentNumber !== null && cancel.includes(e.installmentNumber))
          .map((e) => e.id);
        if (ids.length) {
          await tx
            .update(transactions)
            .set({ deletedAt: now })
            .where(inArray(transactions.id, ids));
        }
        if (refundAmount > 0) {
          const card = await findCard(tx, spaceId, plan.cardId);
          const open = await ensureInvoice(tx, card, openMonth, userId);
          await tx.insert(transactions).values({
            spaceId,
            createdBy: userId,
            type: 'income',
            status: 'settled',
            amount: refundAmount,
            date: today(),
            description: `Estorno: ${plan.description}`,
            cardId: card.id,
            invoiceId: open.id,
            categoryId: plan.categoryId,
            paymentMethod: 'credit',
            settledAt: now,
          });
        }
      } else {
        const ids = entries.filter((e) => e.status !== 'settled').map((e) => e.id);
        if (ids.length) {
          await tx
            .update(transactions)
            .set({ deletedAt: now })
            .where(inArray(transactions.id, ids));
        }
      }
      await tx
        .update(installmentPlans)
        .set({ status: 'cancelled' })
        .where(eq(installmentPlans.id, plan.id));
    });
    return detail(spaceId, id);
  });

  /**
   * Edita um parcelamento (descrição, categoria, valor das parcelas futuras e âncora de
   * fatura no cartão, ADR-022). Com `?preview=1`, só calcula o impacto em cada fatura e
   * avisa se alguma fatura já paga muda de total.
   */
  app.patch('/installment-plans/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const query = updateInstallmentPlanQuerySchema.parse(request.query);
    const body = updateInstallmentPlanBodySchema.parse(request.body ?? {});
    const plan = await findPlan(spaceId, id);
    if (plan.status === 'cancelled') throw badRequest('plan_cancelled', 'Parcelamento cancelado.');
    if (body.categoryId) await categoryForEntry(db, spaceId, body.categoryId, 'expense');
    if (body.anchor) {
      if (!plan.cardId) {
        throw badRequest(
          'not_a_card_plan',
          'Âncora de fatura só existe em parcelamento no cartão.',
        );
      }
      if (body.anchor.number > plan.installments) {
        throw badRequest('invalid_anchor', 'A parcela âncora passa do total de parcelas.');
      }
    }

    const t = today();
    const userId = currentUser(request).id;
    const { entries, statusOf, monthOf, openMonth } = await planState(plan);

    const newAmountOf = (e: TransactionRow): number => {
      if (body.futureAmount === undefined) return e.amount;
      if (plan.cardId) {
        const st = statusOf.get(e.id);
        return st === 'open' || st === 'future' ? body.futureAmount : e.amount;
      }
      return e.status === 'planned' ? body.futureAmount : e.amount;
    };

    let card: CardRow | null = null;
    const replanByEntry = new Map<string, { toInvoiceMonth: string; date: ISODate }>();
    const impacts: UpdateInstallmentPlanPreview['impacts'] = [];
    let maxMonth: string | undefined;

    if (plan.cardId) {
      card = await findCard(db, spaceId, plan.cardId);
      const invRows = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.cardId, card.id), isNull(invoices.deletedAt)));
      const byMonth = new Map(invRows.map((r) => [r.referenceMonth, r]));
      const overrides = (ym: string) => {
        const r = byMonth.get(ym);
        return r ? { closingDate: r.closingDateOverride, dueDate: r.dueDateOverride } : undefined;
      };

      if (body.anchor) {
        const replanned = replanCardInstallments(
          entries.map((e) => ({
            number: e.installmentNumber ?? 1,
            amount: newAmountOf(e),
            invoiceMonth: monthOf.get(e.id) ?? openMonth ?? '',
            anticipated: e.anticipated,
          })),
          body.anchor,
          cardConfig(card),
          overrides,
        );
        entries.forEach((e, idx) => {
          const r = replanned[idx];
          if (r) replanByEntry.set(e.id, { toInvoiceMonth: r.toInvoiceMonth, date: r.date });
        });
      }

      const deltaByMonth = new Map<string, number>();
      for (const e of entries) {
        const oldMonth = monthOf.get(e.id);
        if (!oldMonth) continue;
        const newMonth = replanByEntry.get(e.id)?.toInvoiceMonth ?? oldMonth;
        const nextAmt = newAmountOf(e);
        if (oldMonth !== newMonth || nextAmt !== e.amount) {
          deltaByMonth.set(oldMonth, (deltaByMonth.get(oldMonth) ?? 0) - e.amount);
          deltaByMonth.set(newMonth, (deltaByMonth.get(newMonth) ?? 0) + nextAmt);
        }
      }
      const affectedMonths = [...deltaByMonth.entries()]
        .filter(([, delta]) => delta !== 0)
        .map(([m]) => m)
        .sort();
      maxMonth = affectedMonths.at(-1);
      if (affectedMonths.length) {
        const ledger = await cardLedger(db, card, t, { to: maxMonth });
        const rowByMonth = new Map(ledger.rows.map((r) => [r.referenceMonth, r]));
        for (const m of affectedMonths) {
          const delta = deltaByMonth.get(m) ?? 0;
          const row = rowByMonth.get(m);
          const beforeTotal = row?.total ?? 0;
          const status = row?.status ?? 'future';
          impacts.push({
            referenceMonth: m,
            status,
            beforeTotal,
            afterTotal: beforeTotal + delta,
            paidWarning: status === 'paid' && delta !== 0,
          });
        }
      }
    }

    if (query.preview) {
      const result: UpdateInstallmentPlanPreview = {
        impacts,
        paidWarning: impacts.some((i) => i.paidWarning),
      };
      return result;
    }

    await db.transaction(async (tx) => {
      const nextDescription = body.description ?? plan.description;
      const totalDelta = entries.reduce((sum, e) => sum + (newAmountOf(e) - e.amount), 0);
      await tx
        .update(installmentPlans)
        .set({
          ...(body.description !== undefined ? { description: body.description } : {}),
          ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
          ...(totalDelta !== 0 ? { totalAmount: plan.totalAmount + totalDelta } : {}),
        })
        .where(eq(installmentPlans.id, plan.id));

      for (const e of entries) {
        const patch: Partial<typeof transactions.$inferInsert> = {};
        if (body.description !== undefined && e.installmentNumber) {
          patch.description = label(nextDescription, e.installmentNumber, plan.installments);
        }
        if (body.categoryId !== undefined) patch.categoryId = body.categoryId;
        const nextAmt = newAmountOf(e);
        if (nextAmt !== e.amount) patch.amount = nextAmt;
        const moved = replanByEntry.get(e.id);
        if (card && moved && moved.toInvoiceMonth !== monthOf.get(e.id)) {
          const inv = await ensureInvoice(tx, card, moved.toInvoiceMonth, userId);
          const settled = compareDates(moved.date, t) <= 0;
          patch.invoiceId = inv.id;
          patch.date = moved.date;
          patch.status = settled ? 'settled' : 'planned';
          patch.settledAt = settled ? (e.settledAt ?? new Date()) : null;
        }
        if (Object.keys(patch).length > 0) {
          await tx.update(transactions).set(patch).where(eq(transactions.id, e.id));
        }
      }
      if (card) await cardLedger(tx, card, t, { to: maxMonth });
    });

    return detail(spaceId, id);
  });
}
