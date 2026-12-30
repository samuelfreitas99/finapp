import { compareDates, catchUpStatus, endOfMonth, type CatchUpInvoiceInput } from '@finapp/core';
import { catchUpSettleBatchBodySchema, type CatchUpStatus } from '@finapp/shared';
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createShortTtlCache } from '../../ai';
import { accounts, creditCards, invoices, transactions } from '../../db/schema';
import { currentUser } from '../../plugins/auth';
import { balancesFor } from '../accounts/service';
import { sanitizeAssistantReply } from '../assistant/guardrails';
import { cardLedger } from '../cards/service';
import { recordInstallmentPayment } from '../debts/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { transferLegs } from '../transactions/service';

/** Assistente "Colocar em dia" (`/em-dia`, 12.6). */
export function catchUpRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  const summaryAiCache = createShortTtlCache<string>(5 * 60_000);
  app.get('/catch-up', async (request): Promise<CatchUpStatus> => {
    const spaceId = spaceIdOf(request);
    const t = today();
    const monthEnd = endOfMonth(t);

    const [
      activeAccounts,
      activeCards,
      activityStats,
      accountImportStats,
      invoiceImportStats,
      overdueRows,
      variableRows,
    ] = await Promise.all([
      db
        .select()
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            isNull(accounts.deletedAt),
            isNull(accounts.archivedAt),
          ),
        )
        .orderBy(asc(accounts.createdAt)),
      db
        .select()
        .from(creditCards)
        .where(
          and(
            eq(creditCards.spaceId, spaceId),
            isNull(creditCards.deletedAt),
            isNull(creditCards.archivedAt),
          ),
        )
        .orderBy(asc(creditCards.createdAt)),
      db
        .select({
          accountId: transactions.accountId,
          lastDate: sql<string | null>`max(${transactions.date})`,
          count: sql<string>`count(*)`,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.status, 'settled'),
            isNotNull(transactions.accountId),
            isNull(transactions.deletedAt),
          ),
        )
        .groupBy(transactions.accountId),
      db
        .select({
          accountId: transactions.accountId,
          lastImportedDate: sql<string | null>`max(${transactions.date})`,
          lastImportedAt: sql<
            string | null
          >`to_char(max(${transactions.createdAt}) AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')`,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNotNull(transactions.importKey),
            isNotNull(transactions.accountId),
            isNull(transactions.deletedAt),
          ),
        )
        .groupBy(transactions.accountId),
      db
        .select({
          cardId: invoices.cardId,
          referenceMonth: invoices.referenceMonth,
          count: sql<string>`count(*)`,
          lastImportedAt: sql<
            string | null
          >`to_char(max(${transactions.createdAt}) AT TIME ZONE 'America/Sao_Paulo', 'YYYY-MM-DD')`,
        })
        .from(transactions)
        .innerJoin(invoices, eq(transactions.invoiceId, invoices.id))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNotNull(transactions.importKey),
            isNull(transactions.deletedAt),
          ),
        )
        .groupBy(invoices.cardId, invoices.referenceMonth),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          type: transactions.type,
          amount: transactions.amount,
          description: transactions.description,
          accountId: transactions.accountId,
          estimated: transactions.estimated,
          recurrenceId: transactions.recurrenceId,
          debtInstallmentId: transactions.debtInstallmentId,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.status, 'planned'),
            isNotNull(transactions.accountId),
            isNull(transactions.invoiceId),
            lt(transactions.date, t),
            inArray(transactions.type, ['income', 'expense', 'transfer_in', 'transfer_out']),
            isNull(transactions.deletedAt),
          ),
        )
        .orderBy(asc(transactions.date)),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          type: transactions.type,
          amount: transactions.amount,
          description: transactions.description,
          accountId: transactions.accountId,
          estimated: transactions.estimated,
          recurrenceId: transactions.recurrenceId,
          debtInstallmentId: transactions.debtInstallmentId,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.status, 'planned'),
            eq(transactions.estimated, true),
            isNotNull(transactions.accountId),
            isNull(transactions.invoiceId),
            lte(transactions.date, monthEnd),
            inArray(transactions.type, ['income', 'expense', 'transfer_in', 'transfer_out']),
            isNull(transactions.deletedAt),
          ),
        )
        .orderBy(asc(transactions.date)),
    ]);

    const activeIds = new Set(activeAccounts.map((a) => a.id));
    const balances = await balancesFor(db, spaceId, activeAccounts, t, t);
    const statsMap = new Map(
      activityStats.flatMap((s) =>
        s.accountId ? [[s.accountId, { lastDate: s.lastDate, count: Number(s.count) }]] : [],
      ),
    );
    const accountImportMap = new Map(
      accountImportStats.flatMap((s) =>
        s.accountId
          ? [
              [
                s.accountId,
                {
                  lastImportedDate: s.lastImportedDate,
                  lastImportedAt: s.lastImportedAt,
                },
              ],
            ]
          : [],
      ),
    );
    const invoiceImportMap = new Map(
      invoiceImportStats.map((s) => [
        `${s.cardId}:${s.referenceMonth}`,
        { count: Number(s.count), lastImportedAt: s.lastImportedAt },
      ]),
    );
    const accountNames = new Map(activeAccounts.map((a) => [a.id, a.name]));

    const unpaidInvoices: CatchUpInvoiceInput[] = [];
    const cardsWithoutPaymentAccount: { cardId: string; cardName: string }[] = [];

    for (const c of activeCards) {
      if (!c.paymentAccountId) {
        cardsWithoutPaymentAccount.push({ cardId: c.id, cardName: c.name });
      }
      const ledger = await cardLedger(db, c, t);
      for (const row of ledger.rows) {
        if (
          row.remaining > 0 &&
          (row.status === 'closed' || row.status === 'overdue' || row.status === 'partial')
        ) {
          const imp = invoiceImportMap.get(`${c.id}:${row.referenceMonth}`);
          unpaidInvoices.push({
            cardId: c.id,
            cardName: c.name,
            referenceMonth: row.referenceMonth,
            closingDate: row.closingDate,
            dueDate: row.dueDate,
            status: row.status,
            total: row.total,
            paid: row.paid,
            remaining: row.remaining,
            paymentAccountId: c.paymentAccountId,
            importedItemsCount: imp?.count ?? 0,
            lastImportedAt: imp?.lastImportedAt ?? null,
          });
        }
      }
    }

    const mapPlanned = (r: (typeof overdueRows)[number]) => ({
      id: r.id,
      date: r.date,
      type: r.type as 'income' | 'expense' | 'transfer_in' | 'transfer_out',
      amount: r.amount,
      description: r.description,
      accountId: r.accountId as string,
      accountName: accountNames.get(r.accountId as string) ?? 'Conta',
      estimated: r.estimated,
      recurrenceId: r.recurrenceId,
      debtInstallmentId: r.debtInstallmentId,
    });

    return catchUpStatus({
      today: t,
      accounts: activeAccounts
        .filter((a) => {
          const bal = balances.get(a.id)?.current ?? 0;
          const cnt = statsMap.get(a.id)?.count ?? 0;
          // Esconde caixinhas recém-criadas e ainda vazias para não poluir o checklist.
          return !(a.parentAccountId !== null && bal === 0 && cnt === 0);
        })
        .map((a) => {
          const st = statsMap.get(a.id);
          const imp = accountImportMap.get(a.id);
          return {
            id: a.id,
            name: a.name,
            type: a.type,
            balance: balances.get(a.id)?.current ?? 0,
            initialDate: a.initialDate,
            lastReconciledAt: a.lastReconciledAt,
            lastActivityDate: st?.lastDate ?? null,
            lastImportedDate: imp?.lastImportedDate ?? null,
            lastImportedAt: imp?.lastImportedAt ?? null,
            activityCount: st?.count ?? 0,
            includeInTotals: a.includeInTotals,
          };
        }),
      unpaidInvoices,
      cardsWithoutPaymentAccount,
      overduePlanned: overdueRows
        .filter((r) => r.accountId && activeIds.has(r.accountId))
        .map(mapPlanned),
      variableEntries: variableRows
        .filter((r) => r.accountId && activeIds.has(r.accountId))
        .map(mapPlanned),
    });
  });

  /** Confirma em lote uma lista de lançamentos previstos (ex.: "Confirmar todos do mês"). */
  app.post('/catch-up/settle-batch', async (request) => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const body = catchUpSettleBatchBodySchema.parse(request.body ?? {});
    const t = today();
    const now = new Date();

    let confirmed = 0;
    const settledTransferIds = new Set<string>();

    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.status, 'planned'),
            isNotNull(transactions.accountId),
            isNull(transactions.invoiceId),
            isNull(transactions.deletedAt),
            inArray(transactions.id, body.ids),
          ),
        );

      for (const row of rows) {
        if (compareDates(row.date, t) > 0) continue;
        if (row.transferId) {
          if (settledTransferIds.has(row.transferId)) continue;
          settledTransferIds.add(row.transferId);
          const legs = await transferLegs(tx, spaceId, row.transferId);
          await tx
            .update(transactions)
            .set({ status: 'settled', settledAt: now, estimated: false })
            .where(
              inArray(
                transactions.id,
                legs.map((l) => l.id),
              ),
            );
          confirmed++;
          continue;
        }
        await tx
          .update(transactions)
          .set({ status: 'settled', settledAt: now, estimated: false })
          .where(eq(transactions.id, row.id));
        if (row.debtInstallmentId) {
          await recordInstallmentPayment(tx, {
            installmentId: row.debtInstallmentId,
            amount: row.amount,
            date: row.date,
            transactionId: row.id,
            today: t,
            userId,
          });
        }
        confirmed++;
      }
    });

    return { confirmed };
  });

  /** Orientação proativa curta sobre o que ainda falta no "Colocar em dia" (18.2). */
  app.get('/catch-up/summary-ai', async (request) => {
    const spaceId = spaceIdOf(request);
    const t = today();
    const monthEnd = endOfMonth(t);
    const [activeAccounts, activeCards] = await Promise.all([
      db
        .select({ id: accounts.id })
        .from(accounts)
        .where(
          and(
            eq(accounts.spaceId, spaceId),
            isNull(accounts.deletedAt),
            isNull(accounts.archivedAt),
          ),
        ),
      db
        .select()
        .from(creditCards)
        .where(
          and(
            eq(creditCards.spaceId, spaceId),
            isNull(creditCards.deletedAt),
            isNull(creditCards.archivedAt),
          ),
        ),
    ]);
    const activeAccountIds = activeAccounts.map((a) => a.id);
    const [pendingCountRow, variableCountRow] =
      activeAccountIds.length === 0
        ? [[{ count: '0' }], [{ count: '0' }]]
        : await Promise.all([
            db
              .select({ count: sql<string>`count(*)` })
              .from(transactions)
              .where(
                and(
                  eq(transactions.spaceId, spaceId),
                  eq(transactions.status, 'planned'),
                  inArray(transactions.accountId, activeAccountIds),
                  isNull(transactions.invoiceId),
                  lt(transactions.date, t),
                  inArray(transactions.type, ['income', 'expense', 'transfer_in', 'transfer_out']),
                  isNull(transactions.deletedAt),
                ),
              ),
            db
              .select({ count: sql<string>`count(*)` })
              .from(transactions)
              .where(
                and(
                  eq(transactions.spaceId, spaceId),
                  eq(transactions.status, 'planned'),
                  eq(transactions.estimated, true),
                  inArray(transactions.accountId, activeAccountIds),
                  isNull(transactions.invoiceId),
                  lte(transactions.date, monthEnd),
                  inArray(transactions.type, ['income', 'expense', 'transfer_in', 'transfer_out']),
                  isNull(transactions.deletedAt),
                ),
              ),
          ]);
    const overdue = Number(pendingCountRow[0]?.count ?? 0);
    const variable = Number(variableCountRow[0]?.count ?? 0);
    const missingCards = activeCards.filter((c) => !c.paymentAccountId).map((c) => c.name);
    const unpaidInvoiceLabels: string[] = [];
    for (const c of activeCards) {
      const ledger = await cardLedger(db, c, t);
      for (const row of ledger.rows) {
        if (
          row.remaining > 0 &&
          (row.status === 'closed' || row.status === 'overdue' || row.status === 'partial')
        ) {
          unpaidInvoiceLabels.push(`${c.name} (${row.referenceMonth})`);
        }
      }
    }

    const parts: string[] = [];
    if (missingCards.length > 0) {
      parts.push(`definir a conta de pagamento de ${missingCards.join(', ')}`);
    }
    if (unpaidInvoiceLabels.length > 0) {
      parts.push(
        `dar baixa em ${unpaidInvoiceLabels.length} ${
          unpaidInvoiceLabels.length === 1 ? 'fatura pendente' : 'faturas pendentes'
        } (${unpaidInvoiceLabels.join(', ')})`,
      );
    }
    if (overdue > 0) {
      parts.push(`confirmar ${overdue} previstos vencidos`);
    }
    if (variable > 0) {
      parts.push(`revisar ${variable} valores variáveis`);
    }

    const fallback =
      parts.length === 0
        ? 'Você não tem pendências vencidas nem faturas fechadas em aberto. Vale apenas conferir o saldo final de cada conta.'
        : `Priorize: ${parts.join('; ')}.`;

    if (!ai?.isEnabled()) {
      return { source: 'deterministic' as const, summary: fallback };
    }
    const payload = {
      context: 'Orientação para colocar as finanças em dia',
      faturasPendentes: unpaidInvoiceLabels.length,
      faturas: unpaidInvoiceLabels,
      previstosVencidos: overdue,
      valoresVariaveis: variable,
      cartoesSemContaDePagamento: missingCards,
    };
    const cacheKey = `${spaceId}:${JSON.stringify(payload)}`;
    const cached = summaryAiCache.get(cacheKey);
    if (cached) {
      return { source: 'ai' as const, summary: cached };
    }
    const rawAiText = await ai.summarizeInsights(payload);
    const aiText = rawAiText ? sanitizeAssistantReply(rawAiText) : '';
    if (aiText) summaryAiCache.set(cacheKey, aiText);
    return {
      source: aiText ? ('ai' as const) : ('deterministic' as const),
      summary: aiText || fallback,
    };
  });
}
