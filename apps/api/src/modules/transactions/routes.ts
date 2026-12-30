import {
  addDays,
  adjustmentAmount,
  compareDates,
  matchCategoryRule,
  pastDueCutoffDate,
  stripStatementBoilerplate,
  trigramSimilarity,
  type ISODate,
} from '@finapp/core';
import {
  batchTransactionsBodySchema,
  convertToInvoicePaymentBodySchema,
  convertToTransferBodySchema,
  createAdjustmentBodySchema,
  createTransactionBodySchema,
  createTransferBodySchema,
  listTransactionsQuerySchema,
  settleTransactionBodySchema,
  spaceItemParamsSchema,
  updateTransactionBodySchema,
  type TransactionCleanup,
  type TransactionList,
} from '@finapp/shared';
import {
  and,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import {
  accounts,
  categories,
  categoryRules,
  creditCards,
  debtInstallments,
  debts,
  invoicePayments,
  transactions,
  transactionTags,
} from '../../db/schema';
import type { DbExecutor } from '../../db/seed';
import { badRequest } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { accountForEdit, accountForEntry, balancesFor } from '../accounts/service';
import {
  cardForEntry,
  cardLedger,
  ensureInvoice,
  findCard,
  invoiceMonthFor,
  payInvoice,
} from '../cards/service';
import { findCategory, categoryForEntry, systemCategoryId } from '../categories/routes';
import { recordInstallmentPayment, syncPlannedEntries } from '../debts/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import {
  assertContact,
  decodeCursor,
  encodeCursor,
  enrichTransactions,
  findTransaction,
  setTags,
  toTransaction,
  transferLegs,
  type TransactionRow,
} from './service';

const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Lançamentos, transferências e ajustes de saldo. Todo lançamento fica numa conta do
 * espaço (cartões entram na Fase 3).
 * @see docs/api.md › Lançamentos, RN 1
 */
export function transactionRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  /** Efetivado não pode ter data futura: o que ainda vai acontecer é previsto. */
  const assertSettledDate = (status: string, date: ISODate) => {
    if (status === 'settled' && compareDates(date, today()) > 0) {
      throw badRequest(
        'settled_in_future',
        'Lançamento efetivado não pode ter data futura: use "previsto".',
      );
    }
  };

  const withTags = (rows: TransactionRow[]) => enrichTransactions(db, rows);

  app.get('/transactions', async (request): Promise<TransactionList> => {
    const spaceId = spaceIdOf(request);
    const q = listTransactionsQuerySchema.parse(request.query);
    const t = today();
    const specialCategoryId = q.specialKind
      ? await systemCategoryId(db, spaceId, q.specialKind)
      : null;
    const filters: (SQL | undefined)[] = [
      eq(transactions.spaceId, spaceId),
      isNull(transactions.deletedAt),
      q.from ? gte(transactions.date, q.from) : undefined,
      q.to ? lte(transactions.date, q.to) : undefined,
      q.accountId ? eq(transactions.accountId, q.accountId) : undefined,
      q.cardId ? eq(transactions.cardId, q.cardId) : undefined,
      q.categoryId ? eq(transactions.categoryId, q.categoryId) : undefined,
      q.type ? eq(transactions.type, q.type) : undefined,
      q.transfer ? isNotNull(transactions.transferId) : undefined,
      q.uncategorized
        ? and(
            isNull(transactions.categoryId),
            isNull(transactions.transferId),
            isNull(transactions.invoicePaymentId),
            inArray(transactions.type, ['income', 'expense']),
          )
        : undefined,
      q.specialKind
        ? specialCategoryId
          ? eq(transactions.categoryId, specialCategoryId)
          : sql`false`
        : undefined,
      q.overdue
        ? eq(transactions.status, 'planned')
        : q.status
          ? eq(transactions.status, q.status)
          : undefined,
      q.overdue ? isNull(transactions.invoiceId) : undefined,
      q.overdue ? lte(transactions.date, pastDueCutoffDate(t)) : undefined,
      q.paymentMethod ? eq(transactions.paymentMethod, q.paymentMethod) : undefined,
      q.tag
        ? exists(
            db
              .select({ tagId: transactionTags.tagId })
              .from(transactionTags)
              .where(
                and(
                  eq(transactionTags.transactionId, transactions.id),
                  eq(transactionTags.tagId, q.tag),
                ),
              ),
          )
        : undefined,
      q.q
        ? or(
            ilike(transactions.description, `%${escapeLike(q.q)}%`),
            ilike(transactions.notes, `%${escapeLike(q.q)}%`),
            ilike(transactions.pixCounterparty, `%${escapeLike(q.q)}%`),
          )
        : undefined,
    ];
    if (q.cursor) {
      const c = decodeCursor(q.cursor);
      filters.push(
        or(
          lt(transactions.date, c.date),
          and(eq(transactions.date, c.date), lt(transactions.id, c.id)),
        ),
      );
    }
    const rows = await db
      .select()
      .from(transactions)
      .where(and(...filters))
      .orderBy(desc(transactions.date), desc(transactions.id))
      .limit(q.limit + 1);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      items: await withTags(page),
      nextCursor: rows.length > q.limit && last ? encodeCursor(last) : null,
    };
  });

  /** Ações em lote (confirmar, trocar categoria, excluir) sobre lançamentos selecionados (14.4). */
  app.post('/transactions/batch', async (request) => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const body = batchTransactionsBodySchema.parse(request.body ?? {});
    const t = today();
    const now = new Date();

    let affected = 0;
    await db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            inArray(transactions.id, body.ids),
          ),
        );
      if (rows.length === 0) return;

      if (body.action === 'settle') {
        const doneTransfers = new Set<string>();
        for (const row of rows) {
          if (row.status !== 'planned' || row.invoiceId || compareDates(row.date, t) > 0) continue;
          if (row.transferId) {
            if (doneTransfers.has(row.transferId)) continue;
            doneTransfers.add(row.transferId);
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
            affected++;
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
          affected++;
        }
        return;
      }

      if (body.action === 'delete') {
        const doneTransfers = new Set<string>();
        const touchedCardIds = new Set<string>();
        for (const row of rows) {
          if (row.invoicePaymentId || row.installmentPlanId || row.debtInstallmentId) continue;
          if (row.transferId) {
            if (doneTransfers.has(row.transferId)) continue;
            doneTransfers.add(row.transferId);
            const legs = await transferLegs(tx, spaceId, row.transferId);
            await tx
              .update(transactions)
              .set({ deletedAt: now })
              .where(
                inArray(
                  transactions.id,
                  legs.map((l) => l.id),
                ),
              );
            affected++;
            continue;
          }
          await tx.update(transactions).set({ deletedAt: now }).where(eq(transactions.id, row.id));
          if (row.cardId) touchedCardIds.add(row.cardId);
          affected++;
        }
        for (const cId of touchedCardIds) {
          const card = await findCard(tx, spaceId, cId);
          await cardLedger(tx, card, t);
        }
        return;
      }

      if (body.action === 'mark_third_party') {
        const thirdPartyCatId = await systemCategoryId(tx, spaceId, 'third_party');
        for (const row of rows) {
          if (row.transferId || row.invoicePaymentId || row.type === 'adjustment') continue;
          if (row.type !== 'income' && row.type !== 'expense') continue;
          await tx
            .update(transactions)
            .set({ categoryId: thirdPartyCatId, reimbursesTransactionId: null })
            .where(eq(transactions.id, row.id));
          affected++;
        }
        return;
      }

      if (body.action === 'mark_reimbursement') {
        const reimbCatId = await systemCategoryId(tx, spaceId, 'reimbursement');
        for (const row of rows) {
          if (row.transferId || row.invoicePaymentId || row.type !== 'income') continue;
          await tx
            .update(transactions)
            .set({ categoryId: reimbCatId })
            .where(eq(transactions.id, row.id));
          affected++;
        }
        return;
      }

      // action === 'categorize'
      const cat = body.categoryId ? await findCategory(tx, spaceId, body.categoryId) : null;
      if (cat && (cat.isSystem || cat.archivedAt)) {
        throw badRequest('invalid_category', `A categoria "${cat.name}" não pode ser usada.`);
      }
      for (const row of rows) {
        if (row.transferId || row.invoicePaymentId || row.type === 'adjustment') continue;
        if (cat && row.type !== cat.kind) continue;
        await tx
          .update(transactions)
          .set({ categoryId: cat?.id ?? null, reimbursesTransactionId: null })
          .where(eq(transactions.id, row.id));
        affected++;
      }
    });

    return { affected };
  });

  /** Fila de faxina rápida: sem categoria (com sugestões) e reembolsos sem vínculo (22.2 #2). */
  app.get('/transactions/cleanup', async (request): Promise<TransactionCleanup> => {
    const spaceId = spaceIdOf(request);
    const [uncatRows, rules, recentCategorized, reimbRows] = await Promise.all([
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          type: transactions.type,
          amount: transactions.amount,
          description: transactions.description,
          accountName: accounts.name,
          cardName: creditCards.name,
        })
        .from(transactions)
        .leftJoin(accounts, eq(accounts.id, transactions.accountId))
        .leftJoin(creditCards, eq(creditCards.id, transactions.cardId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            isNull(transactions.categoryId),
            isNull(transactions.transferId),
            isNull(transactions.invoicePaymentId),
            inArray(transactions.type, ['income', 'expense']),
          ),
        )
        .orderBy(desc(transactions.date), desc(transactions.id))
        .limit(100),
      db
        .select({
          id: categoryRules.id,
          pattern: categoryRules.pattern,
          categoryId: categoryRules.categoryId,
          categoryName: categories.name,
          categoryKind: categories.kind,
        })
        .from(categoryRules)
        .innerJoin(categories, eq(categories.id, categoryRules.categoryId))
        .where(
          and(
            eq(categoryRules.spaceId, spaceId),
            isNull(categoryRules.deletedAt),
            isNull(categories.deletedAt),
            isNull(categories.archivedAt),
          ),
        ),
      db
        .select({
          description: transactions.description,
          type: transactions.type,
          categoryId: transactions.categoryId,
          categoryName: categories.name,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            eq(categories.isSystem, false),
            isNull(categories.archivedAt),
            inArray(transactions.type, ['income', 'expense']),
          ),
        )
        .orderBy(desc(transactions.date))
        .limit(300),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          amount: transactions.amount,
          description: transactions.description,
          accountName: accounts.name,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .leftJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            eq(categories.systemKey, 'reimbursement'),
            isNull(transactions.reimbursesTransactionId),
          ),
        )
        .orderBy(desc(transactions.date), desc(transactions.id))
        .limit(100),
    ]);

    const uncategorized = uncatRows.map((row) => {
      const kind = row.type as 'income' | 'expense';
      const cleaned = stripStatementBoilerplate(row.description);
      const matchedRule = matchCategoryRule(
        cleaned || row.description,
        rules.filter((r) => r.categoryKind === kind),
      );
      if (matchedRule) {
        return {
          ...row,
          type: kind,
          accountName: row.accountName ?? null,
          cardName: row.cardName ?? null,
          suggestedCategoryId: matchedRule.categoryId,
          suggestedCategoryName: matchedRule.categoryName,
          suggestionSource: 'rule' as const,
        };
      }
      let bestHist: { categoryId: string; categoryName: string; score: number } | null = null;
      for (const h of recentCategorized) {
        if (h.type !== kind || !h.categoryId) continue;
        const score = trigramSimilarity(
          stripStatementBoilerplate(h.description) || h.description,
          cleaned || row.description,
        );
        if (score >= 0.45 && (!bestHist || score > bestHist.score)) {
          bestHist = { categoryId: h.categoryId, categoryName: h.categoryName, score };
        }
      }
      return {
        ...row,
        type: kind,
        accountName: row.accountName ?? null,
        cardName: row.cardName ?? null,
        suggestedCategoryId: bestHist?.categoryId ?? null,
        suggestedCategoryName: bestHist?.categoryName ?? null,
        suggestionSource: bestHist ? ('history' as const) : null,
      };
    });

    let expenseCandidatesPool: {
      id: string;
      date: string;
      amount: number;
      description: string;
    }[] = [];
    if (reimbRows.length > 0) {
      const dates = reimbRows.map((r) => r.date).sort();
      const minDate = addDays(dates[0] as ISODate, -45);
      const maxDate = addDays(dates.at(-1) as ISODate, 45);
      expenseCandidatesPool = await db
        .select({
          id: transactions.id,
          date: transactions.date,
          amount: transactions.amount,
          description: transactions.description,
        })
        .from(transactions)
        .leftJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            isNull(transactions.deletedAt),
            eq(transactions.status, 'settled'),
            eq(transactions.type, 'expense'),
            isNull(transactions.transferId),
            isNull(transactions.invoicePaymentId),
            or(isNull(transactions.categoryId), eq(categories.isSystem, false)),
            gte(transactions.date, minDate),
            lte(transactions.date, maxDate),
          ),
        )
        .orderBy(desc(transactions.date));
    }

    const unlinkedReimbursements = reimbRows.map((r) => {
      const rTime = Date.parse(`${r.date}T00:00:00Z`);
      const candidates = expenseCandidatesPool
        .filter((e) => {
          const days = Math.abs(Date.parse(`${e.date}T00:00:00Z`) - rTime) / 86_400_000;
          return days <= 45;
        })
        .sort((a, b) => {
          const aExact = a.amount === r.amount ? 0 : 1;
          const bExact = b.amount === r.amount ? 0 : 1;
          if (aExact !== bExact) return aExact - bExact;
          const aCovers = a.amount >= r.amount ? 0 : 1;
          const bCovers = b.amount >= r.amount ? 0 : 1;
          if (aCovers !== bCovers) return aCovers - bCovers;
          const aDays = Math.abs(Date.parse(`${a.date}T00:00:00Z`) - rTime);
          const bDays = Math.abs(Date.parse(`${b.date}T00:00:00Z`) - rTime);
          return aDays - bDays;
        })
        .slice(0, 5)
        .map((c) => ({ ...c, exactAmount: c.amount === r.amount }));

      return {
        ...r,
        accountName: r.accountName ?? null,
        candidates,
      };
    });

    return { uncategorized, unlinkedReimbursements };
  });

  app.get('/transactions/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const [item] = await withTags([await findTransaction(db, spaceId, id)]);
    return item;
  });

  /**
   * Receita ou despesa simples numa conta (inclusive Pix), ou item de cartão: despesa é
   * compra e receita é estorno, na fatura em que cai a data (RN 4).
   */
  app.post('/transactions', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = createTransactionBodySchema.parse(request.body ?? {});
    assertSettledDate(body.status, body.date);
    const userId = currentUser(request).id;
    const row = await db.transaction(async (tx) => {
      let invoiceId: string | null = null;
      if (body.cardId) {
        const card = await cardForEntry(tx, spaceId, body.cardId);
        const month = await invoiceMonthFor(tx, card, body.date);
        invoiceId = (await ensureInvoice(tx, card, month, userId)).id;
      } else if (body.accountId) {
        await accountForEntry(tx, spaceId, body.accountId, body.date);
      }
      if (body.categoryId && !body.specialKind && !body.reimbursesTransactionId) {
        await categoryForEntry(tx, spaceId, body.categoryId, body.type);
      }
      if (body.contactId) await assertContact(tx, spaceId, body.contactId);
      let resolvedCategoryId = body.categoryId ?? null;
      if (body.reimbursesTransactionId) {
        if (body.type !== 'income') {
          throw badRequest('invalid_reimbursement', 'Reembolso precisa ser uma entrada (receita).');
        }
        const orig = await findTransaction(tx, spaceId, body.reimbursesTransactionId);
        if (orig.type !== 'expense') {
          throw badRequest('invalid_reimbursement', 'O reembolso deve ser ligado a uma despesa.');
        }
        resolvedCategoryId = await systemCategoryId(tx, spaceId, 'reimbursement');
      } else if (body.specialKind === 'reimbursement') {
        resolvedCategoryId = await systemCategoryId(tx, spaceId, 'reimbursement');
      } else if (body.specialKind === 'third_party') {
        resolvedCategoryId = await systemCategoryId(tx, spaceId, 'third_party');
      }
      if (body.linkedTransactionId) {
        await findTransaction(tx, spaceId, body.linkedTransactionId);
      }
      const [inserted] = await tx
        .insert(transactions)
        .values({
          spaceId,
          createdBy: userId,
          type: body.type,
          status: body.status,
          amount: body.amount,
          date: body.date,
          description: body.description,
          notes: body.notes ?? null,
          accountId: body.accountId ?? null,
          cardId: body.cardId ?? null,
          invoiceId,
          categoryId: resolvedCategoryId,
          reimbursesTransactionId: body.reimbursesTransactionId ?? null,
          linkedTransactionId: body.linkedTransactionId ?? null,
          paymentMethod: body.cardId ? 'credit' : (body.paymentMethod ?? null),
          pixCounterparty: body.pixCounterparty ?? null,
          contactId: body.contactId ?? null,
          settledAt: body.status === 'settled' ? new Date() : null,
        })
        .returning();
      if (!inserted) throw new Error('falha ao criar lançamento');
      await setTags(tx, spaceId, inserted.id, body.tagIds);
      return inserted;
    });
    const [item] = await withTags([row]);
    return reply.code(201).send(item);
  });

  app.patch('/transactions/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = updateTransactionBodySchema.parse(request.body ?? {});
    const updated = await db.transaction(async (tx) => {
      const current = await findTransaction(tx, spaceId, id);
      if (current.type === 'adjustment') {
        const allowed = new Set(['description', 'notes', 'tagIds']);
        if (Object.keys(body).some((k) => !allowed.has(k))) {
          throw badRequest(
            'adjustment_locked',
            'No ajuste só a descrição, as observações e as tags mudam: exclua e ajuste de novo.',
          );
        }
      }
      if (current.installmentPlanId) {
        const allowed = new Set(['description', 'notes', 'tagIds', 'categoryId', 'status']);
        if (Object.keys(body).some((k) => !allowed.has(k))) {
          throw badRequest(
            'installment_locked',
            'Parcela: valor, data e conta vêm do parcelamento. Para mudar, cancele ou antecipe.',
          );
        }
      }
      if (current.invoicePaymentId) {
        const allowed = new Set(['description', 'notes', 'tagIds']);
        if (Object.keys(body).some((k) => !allowed.has(k))) {
          throw badRequest(
            'invoice_payment_locked',
            'Pagamento de fatura: para mudar valor, data ou conta, exclua e pague de novo.',
          );
        }
      }
      if (current.transferId) return updateTransfer(tx, spaceId, current, body);
      if (current.cardId)
        return updateCardItem(tx, spaceId, current, body, currentUser(request).id);

      const next = {
        status: body.status ?? current.status,
        date: body.date ?? current.date,
        accountId: body.accountId ?? current.accountId,
        paymentMethod:
          body.paymentMethod !== undefined ? body.paymentMethod : current.paymentMethod,
        pixCounterparty:
          body.pixCounterparty !== undefined ? body.pixCounterparty : current.pixCounterparty,
      };
      assertSettledDate(next.status, next.date);
      if (next.pixCounterparty && next.paymentMethod !== 'pix') {
        throw badRequest('pix_counterparty_without_pix', 'Contraparte só vale para Pix.');
      }
      if (next.accountId && (body.accountId !== undefined || body.date !== undefined)) {
        // Conta arquivada continua aceitando edição de lançamentos que já estão nela.
        const moved = body.accountId !== undefined && body.accountId !== current.accountId;
        await (moved ? accountForEntry : accountForEdit)(tx, spaceId, next.accountId, next.date);
      }
      if (
        body.categoryId &&
        current.type !== 'adjustment' &&
        !body.specialKind &&
        !body.reimbursesTransactionId
      ) {
        await categoryForEntry(
          tx,
          spaceId,
          body.categoryId,
          current.type === 'income' ? 'income' : 'expense',
        );
      }
      if (body.contactId) await assertContact(tx, spaceId, body.contactId);
      const { tagIds, specialKind, ...fields } = body;
      let categoryOverride: string | null | undefined;
      if (fields.reimbursesTransactionId) {
        if (current.type !== 'income') {
          throw badRequest('invalid_reimbursement', 'Reembolso precisa ser uma entrada (receita).');
        }
        const orig = await findTransaction(tx, spaceId, fields.reimbursesTransactionId);
        if (orig.type !== 'expense' || orig.id === current.id) {
          throw badRequest(
            'invalid_reimbursement',
            'O reembolso deve ser ligado a uma despesa diferente.',
          );
        }
        categoryOverride = await systemCategoryId(tx, spaceId, 'reimbursement');
      } else if (specialKind === 'reimbursement') {
        categoryOverride = await systemCategoryId(tx, spaceId, 'reimbursement');
      } else if (specialKind === 'third_party') {
        categoryOverride = await systemCategoryId(tx, spaceId, 'third_party');
      } else if (specialKind === null) {
        categoryOverride = fields.categoryId ?? null;
      }
      if (current.debtInstallmentId && current.status === 'settled' && body.status === 'planned') {
        throw badRequest(
          'debt_settled_locked',
          'Para desfazer o pagamento de uma parcela de dívida, exclua o lançamento ou ajuste pela tela da dívida.',
        );
      }
      const clearReimburses =
        !fields.reimbursesTransactionId && (specialKind === null || specialKind === 'third_party');
      if (fields.linkedTransactionId) {
        const linked = await findTransaction(tx, spaceId, fields.linkedTransactionId);
        if (linked.id === current.id) {
          throw badRequest('invalid_link', 'Não é possível vincular um lançamento a ele mesmo.');
        }
      }
      const [row] = await tx
        .update(transactions)
        .set({
          ...fields,
          ...(clearReimburses ? { reimbursesTransactionId: null } : {}),
          ...(categoryOverride !== undefined ? { categoryId: categoryOverride } : {}),
          // Ocorrência de recorrência editada à mão: a geração não mexe mais nela (RN 3).
          ...(current.recurrenceId ? { detached: true } : {}),
          ...(body.amount !== undefined ? { estimated: false } : {}),
          ...(body.status && body.status !== current.status
            ? { settledAt: body.status === 'settled' ? new Date() : null }
            : {}),
        })
        .where(eq(transactions.id, id))
        .returning();
      if (!row) throw new Error('falha ao atualizar lançamento');
      if (current.debtInstallmentId && current.status === 'planned' && row.status === 'settled') {
        await recordInstallmentPayment(tx, {
          installmentId: current.debtInstallmentId,
          amount: row.amount,
          date: row.date,
          transactionId: row.id,
          today: today(),
          userId: currentUser(request).id,
        });
      }
      if (tagIds) await setTags(tx, spaceId, id, tagIds);
      return row;
    });
    const [item] = await withTags([updated]);
    return item;
  });

  /** Numa transferência, valor/data/descrição/status valem para as duas pontas. */
  const updateTransfer = async (
    tx: DbExecutor,
    spaceId: string,
    current: TransactionRow,
    body: ReturnType<typeof updateTransactionBodySchema.parse>,
  ) => {
    const notForTransfers = [
      'categoryId',
      'paymentMethod',
      'pixCounterparty',
      'contactId',
    ] as const;
    if (notForTransfers.some((k) => body[k] !== undefined)) {
      throw badRequest(
        'transfer_field',
        'Transferência não tem categoria, forma de pagamento, Pix ou contato.',
      );
    }
    const legs = await transferLegs(tx, spaceId, current.transferId as string);
    const other = legs.find((l) => l.id !== current.id);
    const date = body.date ?? current.date;
    const status = body.status ?? current.status;
    assertSettledDate(status, date);
    const accountId = body.accountId ?? current.accountId;
    if (other && accountId === other.accountId) {
      throw badRequest('same_account', 'Contas de origem e destino devem ser diferentes.');
    }
    for (const leg of legs) {
      const legAccount = leg.id === current.id ? accountId : leg.accountId;
      if (!legAccount) continue;
      const moved =
        leg.id === current.id && body.accountId !== undefined && body.accountId !== leg.accountId;
      if (moved) await accountForEntry(tx, spaceId, legAccount, date);
      else if (body.date !== undefined) await accountForEdit(tx, spaceId, legAccount, date);
    }
    const shared = {
      ...(body.amount !== undefined ? { amount: body.amount } : {}),
      ...(body.date !== undefined ? { date: body.date } : {}),
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      ...(body.status !== undefined && body.status !== current.status
        ? { status: body.status, settledAt: body.status === 'settled' ? new Date() : null }
        : {}),
    };
    if (Object.keys(shared).length) {
      await tx
        .update(transactions)
        .set(shared)
        .where(
          inArray(
            transactions.id,
            legs.map((l) => l.id),
          ),
        );
    }
    if (body.accountId !== undefined) {
      await tx.update(transactions).set({ accountId }).where(eq(transactions.id, current.id));
    }
    if (body.tagIds) await setTags(tx, spaceId, current.id, body.tagIds);
    return findTransaction(tx, spaceId, current.id);
  };

  /**
   * Item de cartão: valor, data (a fatura acompanha a data, exceto parcelas), descrição,
   * categoria, status e tags. Não vira lançamento de conta.
   */
  const updateCardItem = async (
    tx: DbExecutor,
    spaceId: string,
    current: TransactionRow,
    body: ReturnType<typeof updateTransactionBodySchema.parse>,
    userId: string,
  ) => {
    if (body.accountId !== undefined || body.pixCounterparty || body.paymentMethod) {
      throw badRequest(
        'card_item_field',
        'Item de cartão não tem conta, Pix ou outra forma de pagamento.',
      );
    }
    const status = body.status ?? current.status;
    const date = body.date ?? current.date;
    assertSettledDate(status, date);
    if (body.categoryId && !body.specialKind && !body.reimbursesTransactionId) {
      await categoryForEntry(
        tx,
        spaceId,
        body.categoryId,
        current.type === 'income' ? 'income' : 'expense',
      );
    }
    if (body.contactId) await assertContact(tx, spaceId, body.contactId);
    let invoiceId = current.invoiceId;
    if (body.date !== undefined && body.date !== current.date && !current.installmentPlanId) {
      const card = await findCard(tx, spaceId, current.cardId as string);
      invoiceId = (await ensureInvoice(tx, card, await invoiceMonthFor(tx, card, date), userId)).id;
    }
    const { tagIds, specialKind, ...fields } = body;
    let categoryOverride: string | null | undefined;
    if (fields.reimbursesTransactionId) {
      if (current.type !== 'income') {
        throw badRequest('invalid_reimbursement', 'Reembolso precisa ser uma entrada (receita).');
      }
      const orig = await findTransaction(tx, spaceId, fields.reimbursesTransactionId);
      if (orig.type !== 'expense' || orig.id === current.id) {
        throw badRequest(
          'invalid_reimbursement',
          'O reembolso deve ser ligado a uma despesa diferente.',
        );
      }
      categoryOverride = await systemCategoryId(tx, spaceId, 'reimbursement');
    } else if (specialKind === 'reimbursement') {
      categoryOverride = await systemCategoryId(tx, spaceId, 'reimbursement');
    } else if (specialKind === 'third_party') {
      categoryOverride = await systemCategoryId(tx, spaceId, 'third_party');
    } else if (specialKind === null) {
      categoryOverride = fields.categoryId ?? null;
    }
    if (fields.linkedTransactionId) {
      const linked = await findTransaction(tx, spaceId, fields.linkedTransactionId);
      if (linked.id === current.id) {
        throw badRequest('invalid_link', 'Não é possível vincular um lançamento a ele mesmo.');
      }
    }
    const [row] = await tx
      .update(transactions)
      .set({
        ...fields,
        ...(categoryOverride !== undefined ? { categoryId: categoryOverride } : {}),
        invoiceId,
        ...(body.status && body.status !== current.status
          ? { settledAt: body.status === 'settled' ? new Date() : null }
          : {}),
      })
      .where(eq(transactions.id, current.id))
      .returning();
    if (!row) throw new Error('falha ao atualizar item do cartão');
    if (tagIds) await setTags(tx, spaceId, current.id, tagIds);
    return row;
  };

  /**
   * Exclusão lógica; numa transferência, apaga as duas pontas; num pagamento de fatura,
   * apaga também o registro do pagamento.
   */
  app.delete('/transactions/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const current = await findTransaction(db, spaceId, id);
    if (current.installmentPlanId) {
      throw badRequest(
        'installment_locked',
        'Parcela não é excluída sozinha: cancele o parcelamento.',
      );
    }
    const now = new Date();
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({ deletedAt: now })
        .where(
          current.transferId
            ? and(
                eq(transactions.transferId, current.transferId),
                eq(transactions.spaceId, spaceId),
              )
            : eq(transactions.id, id),
        );
      if (current.invoicePaymentId) {
        await tx
          .update(invoicePayments)
          .set({ deletedAt: now })
          .where(eq(invoicePayments.id, current.invoicePaymentId));
      }
      if (current.debtInstallmentId && current.status === 'settled') {
        const [inst] = await tx
          .select()
          .from(debtInstallments)
          .where(
            and(
              eq(debtInstallments.id, current.debtInstallmentId),
              isNull(debtInstallments.deletedAt),
            ),
          );
        if (inst) {
          const nextPaid = Math.max(0, inst.paidAmount - current.amount);
          await tx
            .update(debtInstallments)
            .set({
              paidAmount: nextPaid,
              paidDate: nextPaid > 0 ? inst.paidDate : null,
              status: nextPaid > 0 ? 'partial' : 'pending',
              transactionId: null,
            })
            .where(eq(debtInstallments.id, inst.id));
          const [debt] = await tx.select().from(debts).where(eq(debts.id, inst.debtId));
          if (debt) {
            const reopened =
              debt.status === 'paid_off'
                ? ((
                    await tx
                      .update(debts)
                      .set({ status: 'active' })
                      .where(eq(debts.id, debt.id))
                      .returning()
                  )[0] ?? { ...debt, status: 'active' as const })
                : debt;
            await syncPlannedEntries(tx, reopened, today(), currentUser(request).id);
          }
        }
      }
    });
    return reply.code(204).send();
  });

  /**
   * Efetiva um previsto, com valor/data/conta reais. Data padrão: a prevista, se já
   * passou; senão hoje. Numa transferência, efetiva as duas pontas (sem trocar conta).
   */
  app.post('/transactions/:id/settle', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = settleTransactionBodySchema.parse(request.body ?? {});
    const updated = await db.transaction(async (tx) => {
      const current = await findTransaction(tx, spaceId, id);
      if (current.status === 'settled') {
        throw badRequest('already_settled', 'Este lançamento já está efetivado.');
      }
      const t = today();
      const date = body.date ?? (compareDates(current.date, t) <= 0 ? current.date : t);
      assertSettledDate('settled', date);
      const values = {
        status: 'settled' as const,
        settledAt: new Date(),
        // Valor variável (conta de luz): ao confirmar, deixa de ser estimado.
        estimated: false,
        date,
        ...(body.amount !== undefined ? { amount: body.amount } : {}),
      };
      if (current.transferId) {
        if (body.accountId !== undefined) {
          throw badRequest('transfer_field', 'Para trocar a conta da transferência, edite-a.');
        }
        const legs = await transferLegs(tx, spaceId, current.transferId);
        for (const leg of legs) {
          if (leg.accountId) await accountForEdit(tx, spaceId, leg.accountId, date);
        }
        await tx
          .update(transactions)
          .set(values)
          .where(
            inArray(
              transactions.id,
              legs.map((l) => l.id),
            ),
          );
        return findTransaction(tx, spaceId, id);
      }
      if (current.cardId && body.accountId !== undefined) {
        throw badRequest('card_item_field', 'Item de cartão não tem conta.');
      }
      const accountId = body.accountId ?? current.accountId;
      if (accountId) {
        const moved = body.accountId !== undefined && body.accountId !== current.accountId;
        await (moved ? accountForEntry : accountForEdit)(tx, spaceId, accountId, date);
      }
      const [row] = await tx
        .update(transactions)
        .set({ ...values, accountId })
        .where(eq(transactions.id, id))
        .returning();
      if (!row) throw new Error('falha ao efetivar');
      // Parcela de dívida confirmada aqui também conta como paga na dívida.
      if (row.debtInstallmentId) {
        await recordInstallmentPayment(tx, {
          installmentId: row.debtInstallmentId,
          amount: row.amount,
          date: row.date,
          transactionId: row.id,
          today: t,
          userId: currentUser(request).id,
        });
      }
      return row;
    });
    const [item] = await withTags([updated]);
    return item;
  });

  /** Transferência entre contas do espaço: saída na origem e entrada no destino. */
  app.post('/transfers', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = createTransferBodySchema.parse(request.body ?? {});
    assertSettledDate(body.status, body.date);
    const legs = await db.transaction(async (tx) => {
      await accountForEntry(tx, spaceId, body.fromAccountId, body.date);
      await accountForEntry(tx, spaceId, body.toAccountId, body.date);
      const transferId = uuidv7();
      const common = {
        spaceId,
        createdBy: currentUser(request).id,
        status: body.status,
        amount: body.amount,
        date: body.date,
        description: body.description,
        notes: body.notes ?? null,
        categoryId: await systemCategoryId(tx, spaceId, 'transfer'),
        transferId,
        settledAt: body.status === 'settled' ? new Date() : null,
      };
      return tx
        .insert(transactions)
        .values([
          { ...common, type: 'transfer_out' as const, accountId: body.fromAccountId },
          { ...common, type: 'transfer_in' as const, accountId: body.toAccountId },
        ])
        .returning();
    });
    const items = await withTags(legs);
    return reply.code(201).send({ transferId: legs[0]?.transferId ?? null, items });
  });

  /**
   * Converte uma receita ou despesa de conta em transferência entre contas do espaço,
   * preservando `id`, `import_key`, anexos e tags na perna original (12.2).
   */
  app.post('/transactions/:id/convert-transfer', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = convertToTransferBodySchema.parse(request.body ?? {});
    const current = await findTransaction(db, spaceId, id);
    if (!current.accountId || (current.type !== 'income' && current.type !== 'expense')) {
      throw badRequest(
        'cannot_convert',
        'Só receitas e despesas de conta podem virar transferência.',
      );
    }
    if (
      current.transferId ||
      current.installmentPlanId ||
      current.debtInstallmentId ||
      current.invoicePaymentId
    ) {
      throw badRequest(
        'cannot_convert',
        'Este lançamento já está ligado a outra operação e não pode virar transferência.',
      );
    }
    if (body.counterpartAccountId === current.accountId) {
      throw badRequest('same_account', 'Escolha uma conta diferente da conta do lançamento.');
    }
    const legs = await db.transaction(async (tx) => {
      await accountForEntry(tx, spaceId, body.counterpartAccountId, current.date);
      const transferId = uuidv7();
      const transferCatId = await systemCategoryId(tx, spaceId, 'transfer');
      const currentType =
        current.type === 'expense' ? ('transfer_out' as const) : ('transfer_in' as const);
      const otherType =
        current.type === 'expense' ? ('transfer_in' as const) : ('transfer_out' as const);
      const [updated] = await tx
        .update(transactions)
        .set({
          type: currentType,
          categoryId: transferCatId,
          transferId,
        })
        .where(eq(transactions.id, current.id))
        .returning();
      const [counterpart] = await tx
        .insert(transactions)
        .values({
          spaceId,
          createdBy: currentUser(request).id,
          type: otherType,
          status: current.status,
          amount: current.amount,
          date: current.date,
          description: current.description,
          notes: current.notes,
          accountId: body.counterpartAccountId,
          categoryId: transferCatId,
          transferId,
          settledAt: current.settledAt,
        })
        .returning();
      if (!updated || !counterpart) throw new Error('falha ao converter em transferência');
      return [updated, counterpart];
    });
    return { transferId: legs[0]?.transferId ?? null, items: await withTags(legs) };
  });

  /**
   * Converte uma despesa efetivada de conta em pagamento de fatura de cartão, mantendo
   * `id` e `import_key` e dando baixa na fatura escolhida (12.3).
   */
  app.post('/transactions/:id/convert-invoice-payment', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const body = convertToInvoicePaymentBodySchema.parse(request.body ?? {});
    const current = await findTransaction(db, spaceId, id);
    if (!current.accountId || current.type !== 'expense' || current.status !== 'settled') {
      throw badRequest(
        'cannot_convert',
        'Só despesas efetivadas de conta podem virar pagamento de fatura.',
      );
    }
    if (
      current.transferId ||
      current.installmentPlanId ||
      current.debtInstallmentId ||
      current.invoicePaymentId
    ) {
      throw badRequest(
        'cannot_convert',
        'Este lançamento já está ligado a outra operação e não pode virar pagamento de fatura.',
      );
    }
    const card = await findCard(db, spaceId, body.cardId);
    const accountId = current.accountId;
    const t = today();
    await db.transaction(async (tx) => {
      await payInvoice(tx, {
        spaceId,
        card,
        month: body.referenceMonth,
        accountId,
        amount: current.amount,
        date: current.date,
        userId: currentUser(request).id,
        transactionId: current.id,
      });
      await cardLedger(tx, card, t, { to: body.referenceMonth });
    });
    const [updated] = await withTags([await findTransaction(db, spaceId, id)]);
    return updated;
  });

  /**
   * Ajuste de saldo: lança a diferença entre o saldo real informado e o saldo efetivado
   * calculado até a data (RN 1). Sem diferença, não cria nada.
   */
  app.post('/adjustments', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = createAdjustmentBodySchema.parse(request.body ?? {});
    const t = today();
    const date = body.date ?? t;
    assertSettledDate('settled', date);
    const account = await accountForEntry(db, spaceId, body.accountId, date);
    const balance = (await balancesFor(db, spaceId, [account], date, date)).get(account.id);
    if (!balance) throw new Error('saldo não calculado');
    const diff = adjustmentAmount(balance.current, body.realBalance);
    if (diff === null) {
      await db
        .update(accounts)
        .set({ lastReconciledAt: date, lastReconciledBalance: body.realBalance })
        .where(eq(accounts.id, account.id));
      return reply.code(200).send({ adjustment: null, balance: balance.current });
    }
    const [row] = await db
      .insert(transactions)
      .values({
        spaceId,
        createdBy: currentUser(request).id,
        type: 'adjustment',
        status: 'settled',
        amount: diff,
        date,
        description: body.description,
        notes: body.notes ?? null,
        accountId: account.id,
        categoryId: await systemCategoryId(db, spaceId, 'adjustment'),
        settledAt: new Date(),
      })
      .returning();
    if (!row) throw new Error('falha ao criar ajuste');
    await db
      .update(accounts)
      .set({ lastReconciledAt: date, lastReconciledBalance: body.realBalance })
      .where(eq(accounts.id, account.id));
    return reply.code(201).send({ adjustment: toTransaction(row), balance: body.realBalance });
  });
}
