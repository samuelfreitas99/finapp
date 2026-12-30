import {
  debtBodySchema,
  parseDraftBodySchema,
  spaceItemParamsSchema,
  updateDebtBodySchema,
  type Debt,
  type DebtDetail,
  type DebtPreview,
} from '@finapp/shared';
import { and, desc, eq, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { addDays, amortizeExtra, compareDates, parseDebtDraft } from '@finapp/core';
import { accounts, categories, creditCards, debts, transactions } from '../../db/schema';
import { badRequest } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { accountForEntry } from '../accounts/service';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { cardForEntry } from '../cards/service';
import { systemCategoryId } from '../categories/routes';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { assertContact } from '../transactions/service';
import { debtActionRoutes } from './actions';
import { debtPropertyRoutes, indexValueRoutes } from './property';
import {
  findDebt,
  insertDebt,
  installmentsByDebtIds,
  installmentsOf,
  phasesOf,
  scheduleOf,
  summaryOf,
  syncPlannedEntries,
  toCorePhase,
  toInstallmentDtos,
  type DebtRow,
  type InstallmentRow,
} from './service';

/**
 * Dívidas e empréstimos: prévia, cadastro (todos os sistemas e fases), painel e
 * cronograma.
 * @see docs/api.md › Dívidas, RN 6
 */
export function debtRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const toDebt = async (debt: DebtRow, preloadedRows?: InstallmentRow[]): Promise<Debt> => {
    const t = today();
    const rows = preloadedRows ?? (await installmentsOf(db, debt.id));
    const summary = summaryOf(rows, t);
    const dtos = toInstallmentDtos(rows, t);
    return {
      id: debt.id,
      name: debt.name,
      direction: debt.direction,
      kind: debt.kind,
      contactId: debt.contactId,
      institution: debt.institution,
      principal: debt.principal,
      paymentAccountId: debt.paymentAccountId,
      paymentCardId: debt.paymentCardId,
      completionDate: debt.completionDate,
      completionDeadline: debt.completionDeadline,
      completionConfirmed: debt.completionConfirmed,
      assetValue: debt.assetValue,
      equity: debt.assetValue !== null ? debt.assetValue - summary.outstandingPrincipal : null,
      status: debt.status,
      notes: debt.notes,
      summary,
      next: debt.status === 'active' ? (dtos.find((d) => d.status !== 'paid') ?? null) : null,
    };
  };

  const detail = async (spaceId: string, id: string): Promise<DebtDetail> => {
    const debt = await findDebt(db, spaceId, id);
    const t = today();
    const [phases, rows] = await Promise.all([phasesOf(db, debt.id), installmentsOf(db, debt.id)]);
    const base = await toDebt(debt, rows);
    return {
      ...base,
      phases: phases.map((p) => ({
        id: p.id,
        position: p.position,
        name: p.name,
        system: p.system,
        principal: p.principal,
        rateMonthly: p.rateMonthly,
        index: p.index,
        installments: p.installments,
        startDate: p.startDate,
        endDate: p.endDate,
        endsAtCompletion: p.endsAtCompletion,
        startsAfterCompletion: p.startsAfterCompletion,
        summary: summaryOf(
          rows.filter((r) => r.phaseId === p.id),
          t,
        ),
      })),
      installments: toInstallmentDtos(rows, t),
    };
  };

  debtActionRoutes(app, { db, today }, detail);
  debtPropertyRoutes(app, { db, today }, detail);
  indexValueRoutes(app, { db, today });

  /** Rascunho de dívida/financiamento a partir de texto livre (somente leitura). */
  app.post('/debts/parse-draft', async (request) => {
    const spaceId = spaceIdOf(request);
    const { text } = parseDraftBodySchema.parse(request.body ?? {});
    const draft = parseDebtDraft(text, today());
    const [spaceAccounts, spaceCards] = await Promise.all([
      db
        .select({ id: accounts.id, name: accounts.name })
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            isNull(accounts.deletedAt),
            isNull(accounts.archivedAt),
          ),
        ),
      db
        .select({ id: creditCards.id, name: creditCards.name })
        .from(creditCards)
        .where(
          and(
            eq(creditCards.spaceId, spaceId),
            isNull(creditCards.deletedAt),
            isNull(creditCards.archivedAt),
          ),
        ),
    ]);
    const instLower = (draft.institution ?? '').toLowerCase();
    const matchedAccount = instLower
      ? (spaceAccounts.find(
          (a) =>
            a.name.toLowerCase().includes(instLower) || instLower.includes(a.name.toLowerCase()),
        ) ?? null)
      : null;
    const matchedCard =
      draft.kind === 'card_loan' && instLower
        ? (spaceCards.find(
            (c) =>
              c.name.toLowerCase().includes(instLower) || instLower.includes(c.name.toLowerCase()),
          ) ?? null)
        : null;
    return {
      ...draft,
      matchedAccountId: matchedAccount?.id ?? null,
      matchedCardId: matchedCard?.id ?? null,
    };
  });

  /** Cronograma e painel sem gravar. */
  app.post('/debts/preview', async (request): Promise<DebtPreview> => {
    spaceIdOf(request);
    const body = debtBodySchema.parse(request.body ?? {});
    const rows = scheduleOf(body.phases.map(toCorePhase), body.completionDate);
    const summary = summaryOf(
      rows.map((r) => ({
        dueDate: r.dueDate,
        amount: r.amount,
        principalPart: r.principalPart,
        interestPart: r.interestPart,
        paidAmount: r.number <= body.paidInstallments ? r.amount : 0,
        status: r.number <= body.paidInstallments ? ('paid' as const) : ('pending' as const),
      })),
      today(),
    );
    return {
      rows: rows.map((r) => ({
        number: r.number,
        phase: r.phase,
        phaseNumber: r.phaseNumber,
        dueDate: r.dueDate,
        amount: r.amount,
        principalPart: r.principalPart,
        interestPart: r.interestPart,
        balanceAfter: r.balanceAfter,
        estimated: r.estimated ?? false,
      })),
      summary,
    };
  });

  app.post('/debts', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = debtBodySchema.parse(request.body ?? {});
    const userId = currentUser(request).id;
    const t = today();
    const rows = scheduleOf(body.phases.map(toCorePhase), body.completionDate);
    if (body.paidInstallments > rows.length) {
      throw badRequest('invalid_debt', 'Mais parcelas pagas do que parcelas no cronograma.');
    }
    const id = await db.transaction(async (tx) => {
      if (body.paymentAccountId) await accountForEntry(tx, spaceId, body.paymentAccountId, t);
      if (body.paymentCardId) await cardForEntry(tx, spaceId, body.paymentCardId);
      if (body.contactId) await assertContact(tx, spaceId, body.contactId);
      const debt = await insertDebt(tx, spaceId, userId, body, rows);
      if (body.moneyAccountId && debt.principal > 0) {
        // Dinheiro que entrou (devo) ou saiu (me devem): não é renda nem gasto (RN 6.6).
        const date = body.moneyDate ?? t;
        if (compareDates(date, t) > 0) {
          throw badRequest('settled_in_future', 'A data do dinheiro não pode ser futura.');
        }
        await accountForEntry(tx, spaceId, body.moneyAccountId, date);
        const owedToMe = debt.direction === 'owed_to_me';
        await tx.insert(transactions).values({
          spaceId,
          createdBy: userId,
          type: owedToMe ? 'expense' : 'income',
          status: 'settled',
          amount: debt.principal,
          date,
          description: owedToMe
            ? `Empréstimo concedido: ${debt.name}`
            : `Empréstimo recebido: ${debt.name}`,
          accountId: body.moneyAccountId,
          categoryId: await systemCategoryId(tx, spaceId, 'loan'),
          settledAt: new Date(),
        });
      }
      await syncPlannedEntries(tx, debt, t, userId);
      return debt.id;
    });
    return reply.code(201).send(await detail(spaceId, id));
  });

  app.get('/debts', async (request) => {
    const spaceId = spaceIdOf(request);
    const rows = await db
      .select()
      .from(debts)
      .where(and(eq(debts.spaceId, spaceId), isNull(debts.deletedAt)))
      .orderBy(desc(debts.createdAt));
    const byDebt = await installmentsByDebtIds(
      db,
      rows.map((r) => r.id),
    );
    return { items: await Promise.all(rows.map((r) => toDebt(r, byDebt.get(r.id) ?? []))) };
  });

  app.get('/debts/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    return detail(spaceId, id);
  });

  /** Dados cadastrais (nome, contato, instituição, valor do bem, observações). */
  app.patch('/debts/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = updateDebtBodySchema.parse(request.body ?? {});
    await findDebt(db, spaceId, id);
    if (body.contactId) await assertContact(db, spaceId, body.contactId);
    await db.update(debts).set(body).where(eq(debts.id, id));
    return detail(spaceId, id);
  });

  /** Análise sob demanda da dívida/financiamento com cálculo determinístico + resumo opcional da IA. */
  app.get('/debts/:id/ai-advice', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const debt = await findDebt(db, spaceId, id);
    const t = today();
    const [phases, rows, incomeRows] = await Promise.all([
      phasesOf(db, debt.id),
      installmentsOf(db, debt.id),
      db
        .select({ amount: transactions.amount })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.type, 'income'),
            eq(transactions.status, 'settled'),
            isNull(transactions.transferId),
            isNull(transactions.invoiceId),
            isNull(transactions.reimbursesTransactionId),
            or(isNull(transactions.categoryId), eq(categories.isSystem, false)),
            isNull(transactions.deletedAt),
            gte(transactions.date, addDays(t, -90)),
            lte(transactions.date, t),
          ),
        ),
    ]);
    const summary = summaryOf(rows, t);
    const dtos = toInstallmentDtos(rows, t);
    const nextPending = dtos.find((d) => d.status !== 'paid') ?? null;
    const avgMonthlyIncome = Math.round(incomeRows.reduce((s, r) => s + r.amount, 0) / 3);
    const nextPaymentAmount = nextPending
      ? Math.max(0, nextPending.amount - nextPending.paidAmount - nextPending.discount)
      : null;
    const incomeCommitmentPct =
      avgMonthlyIncome > 0 && nextPaymentAmount !== null
        ? Math.round((nextPaymentAmount / avgMonthlyIncome) * 100)
        : null;

    let extraAmortizationSample: {
      extraAmount: number;
      reduceTermSavings: number;
      reduceTermMonthsSaved: number;
      reduceInstallmentSavings: number;
    } | null = null;

    if (
      debt.status === 'active' &&
      debt.direction === 'i_owe' &&
      summary.outstandingPrincipal > 0
    ) {
      const pendingRows = rows
        .filter((r) => r.status !== 'paid')
        .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
      const firstPending = pendingRows[0];
      const activePhase = firstPending
        ? phases.find((p) => p.id === firstPending.phaseId)
        : undefined;
      if (
        firstPending &&
        activePhase &&
        (activePhase.system === 'price' || activePhase.system === 'sac') &&
        activePhase.rateMonthly !== null &&
        Number(activePhase.rateMonthly) > 0
      ) {
        const phasePending = pendingRows.filter((r) => r.phaseId === activePhase.id);
        const phaseBalance = phasePending.reduce(
          (s, r) => s + Math.max(0, r.principalPart - Math.min(r.paidAmount, r.principalPart)),
          0,
        );
        const baseInterest = phasePending.reduce((s, r) => s + r.interestPart, 0);
        const rate = Number(activePhase.rateMonthly);
        if (phaseBalance > 1000 && phasePending.length >= 2) {
          const extraAmount = Math.min(
            phaseBalance - 100,
            Math.max(100000, Math.round(phaseBalance * 0.1)),
          );
          if (extraAmount > 0 && extraAmount < phaseBalance) {
            const byTerm = amortizeExtra({
              system: activePhase.system,
              balance: phaseBalance,
              monthlyRate: rate,
              remainingInstallments: phasePending.length,
              extra: extraAmount,
              mode: 'reduce_term',
              nextDueDate: firstPending.dueDate,
            });
            const byInst = amortizeExtra({
              system: activePhase.system,
              balance: phaseBalance,
              monthlyRate: rate,
              remainingInstallments: phasePending.length,
              extra: extraAmount,
              mode: 'reduce_installment',
              nextDueDate: firstPending.dueDate,
            });
            const termInterest = byTerm.reduce((s, r) => s + r.interestPart, 0);
            const instInterest = byInst.reduce((s, r) => s + r.interestPart, 0);
            extraAmortizationSample = {
              extraAmount,
              reduceTermSavings: Math.max(0, baseInterest - termInterest),
              reduceTermMonthsSaved: Math.max(0, phasePending.length - byTerm.length),
              reduceInstallmentSavings: Math.max(0, baseInterest - instInterest),
            };
          }
        }
      }
    }

    const fmt = (cents: number) =>
      (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });

    const parts: string[] = [];
    parts.push(
      `Saldo devedor principal: ${fmt(summary.outstandingPrincipal)} (${summary.remainingCount} parcela(s) restante(s)).`,
    );
    if (summary.interestToPay > 0) {
      parts.push(`Juros previstos até o fim: ${fmt(summary.interestToPay)}.`);
    }
    if (summary.lateCount > 0) {
      parts.push(`Atenção: há ${summary.lateCount} parcela(s) em atraso.`);
    }
    if (incomeCommitmentPct !== null) {
      parts.push(
        `A próxima parcela compromete cerca de ${incomeCommitmentPct}% da renda média recente.`,
      );
    }
    if (extraAmortizationSample) {
      parts.push(
        `Um aporte extra de ${fmt(extraAmortizationSample.extraAmount)} reduzindo prazo economiza cerca de ${fmt(extraAmortizationSample.reduceTermSavings)} em juros (${extraAmortizationSample.reduceTermMonthsSaved} mês(es) a menos), contra ${fmt(extraAmortizationSample.reduceInstallmentSavings)} reduzindo parcela.`,
      );
    }
    const fallback = parts.join(' ');

    const metrics = {
      outstandingPrincipal: summary.outstandingPrincipal,
      remainingInterest: summary.interestToPay,
      remainingCount: summary.remainingCount,
      lateCount: summary.lateCount,
      nextPaymentAmount,
      incomeCommitmentPct,
      extraAmortizationSample,
    };

    if (!ai?.isEnabled()) {
      return { source: 'deterministic' as const, summary: fallback, metrics };
    }

    const rawAiText = await ai.summarizeInsights({
      context: 'Análise prática de financiamento ou dívida pessoal',
      debtName: debt.name,
      direction: debt.direction === 'owed_to_me' ? 'a_receber' : 'a_pagar',
      saldoDevedor: fmt(summary.outstandingPrincipal),
      jurosRestantes: fmt(summary.interestToPay),
      parcelasRestantes: summary.remainingCount,
      parcelasAtrasadas: summary.lateCount,
      proximaParcela: nextPaymentAmount !== null ? fmt(nextPaymentAmount) : null,
      comprometimentoRendaPct: incomeCommitmentPct,
      simulacaoAporteExtra: extraAmortizationSample
        ? {
            aporteExtra: fmt(extraAmortizationSample.extraAmount),
            economiaReduzirPrazo: fmt(extraAmortizationSample.reduceTermSavings),
            mesesEconomizados: extraAmortizationSample.reduceTermMonthsSaved,
            economiaReduzirParcela: fmt(extraAmortizationSample.reduceInstallmentSavings),
          }
        : null,
    });
    const aiText = rawAiText ? sanitizeAssistantReply(rawAiText) : '';

    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      summary: aiText || fallback,
      metrics,
    };
  });

  /**
   * Cancela a dívida (cadastro errado ou acordo desfeito): some dos totais e os previstos
   * das parcelas não pagas são apagados. Pagamentos feitos continuam no histórico.
   */
  app.delete('/debts/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const debt = await findDebt(db, spaceId, id);
    const rows = await installmentsOf(db, debt.id);
    await db.transaction(async (tx) => {
      await tx.update(debts).set({ status: 'cancelled' }).where(eq(debts.id, debt.id));
      if (rows.length) {
        await tx
          .update(transactions)
          .set({ deletedAt: new Date() })
          .where(
            and(
              inArray(
                transactions.debtInstallmentId,
                rows.map((r) => r.id),
              ),
              eq(transactions.status, 'planned'),
              isNull(transactions.deletedAt),
            ),
          );
      }
    });
    return reply.code(204).send();
  });
}
