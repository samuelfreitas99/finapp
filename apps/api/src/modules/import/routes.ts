import {
  addDays,
  classifyStatementLine,
  importKeys,
  isInvoicePaymentLine,
  matchCategoryRule,
  matchInvoiceCandidate,
  normalizeText,
  parseCSVStatement,
  parseOFX,
  reconcileStatement,
  suggestRulePattern,
  type InvoiceCandidate,
} from '@finapp/core';
import {
  categoryRuleBodySchema,
  importCommitBodySchema,
  importPreviewBodySchema,
  spaceItemParamsSchema,
  type CategoryRule,
  type ImportPreview,
  type ImportResult,
  type ImportRow,
} from '@finapp/shared';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import {
  accounts,
  categories,
  categoryRules,
  creditCards,
  debts,
  invoices,
  transactions,
  userSettings,
} from '../../db/schema';
import { badRequest, notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { accountForEntry, findAccount } from '../accounts/service';
import { cardForEntry, cardLedger, ensureInvoice, findCard, payInvoice } from '../cards/service';
import { findCategory, systemCategoryId } from '../categories/routes';
import { recordInstallmentPayment } from '../debts/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { transferLegs } from '../transactions/service';

const BODY_LIMIT = 3 * 1024 * 1024;
/** Janela de busca de lançamentos existentes (o previsto pode estar até 10 dias longe). */
const MATCH_WINDOW_DAYS = 10;

/** Importação de extrato (OFX/CSV) com deduplicação e regras de categoria. */
export function importRoutes(app: FastifyInstance, { db, today }: SpaceContext) {
  const rulesOf = async (spaceId: string) =>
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
      )
      .orderBy(asc(categoryRules.pattern));

  /** Conta do extrato, ou cartão + fatura do mês (a fatura pode ainda não existir). */
  const resolveTarget = async (
    spaceId: string,
    body: {
      accountId?: string | undefined;
      cardId?: string | undefined;
      invoiceMonth?: string | undefined;
    },
  ) => {
    if (body.cardId) {
      const card = await cardForEntry(db, spaceId, body.cardId);
      const month = body.invoiceMonth as string;
      const [invoice] = await db
        .select()
        .from(invoices)
        .where(and(eq(invoices.cardId, card.id), eq(invoices.referenceMonth, month)));
      return { kind: 'card' as const, card, month, invoice: invoice ?? null };
    }
    const account = await findAccount(db, spaceId, body.accountId as string);
    return { kind: 'account' as const, account };
  };

  /** Lê o extrato e marca o que já existe; nada é gravado. */
  app.post(
    '/import/preview',
    { bodyLimit: BODY_LIMIT },
    async (request): Promise<ImportPreview> => {
      const spaceId = spaceIdOf(request);
      const body = importPreviewBodySchema.parse(request.body ?? {});
      const target = await resolveTarget(spaceId, body);
      const card = target.kind === 'card';
      const parsed =
        body.format === 'ofx'
          ? parseOFX(body.content)
          : parseCSVStatement(body.content, { invert: body.invert });
      if (parsed.error) throw badRequest('invalid_statement', parsed.error);

      const keys = importKeys(parsed.entries);
      const dates = parsed.entries.map((e) => e.date).sort();
      const from = dates[0] ?? '';
      const to = dates.at(-1) ?? '';
      const where =
        target.kind === 'account'
          ? and(
              eq(transactions.accountId, target.account.id),
              gte(transactions.date, from ? addDays(from, -MATCH_WINDOW_DAYS) : ''),
              lte(transactions.date, to ? addDays(to, MATCH_WINDOW_DAYS) : ''),
            )
          : target.invoice
            ? eq(transactions.invoiceId, target.invoice.id)
            : null;
      const existing = !where
        ? []
        : await db
            .select({
              id: transactions.id,
              key: transactions.importKey,
              date: transactions.date,
              amount: transactions.amount,
              type: transactions.type,
              status: transactions.status,
              estimated: transactions.estimated,
              debtInstallmentId: transactions.debtInstallmentId,
              installmentPlanId: transactions.installmentPlanId,
              description: transactions.description,
            })
            .from(transactions)
            .where(
              and(
                where,
                isNull(transactions.deletedAt),
                inArray(
                  transactions.type,
                  target.kind === 'account'
                    ? ['income', 'expense', 'transfer_in', 'transfer_out']
                    : ['income', 'expense'],
                ),
              ),
            );
      // Chaves já importadas, inclusive de lançamentos excluídos: o que foi apagado não volta.
      const knownKeys = new Set(
        (
          await db
            .select({ key: transactions.importKey })
            .from(transactions)
            .where(
              and(
                target.kind === 'account'
                  ? eq(transactions.accountId, target.account.id)
                  : eq(transactions.cardId, target.card.id),
                inArray(transactions.importKey, keys),
              ),
            )
        ).flatMap((r) => (r.key ? [r.key] : [])),
      );
      const byId = new Map(existing.map((e) => [e.id, e]));
      // Conciliação: só itens novos (não importados antes) procuram o lançamento existente.
      const matches = reconcileStatement(
        // Valor 0 nunca casa: já importado, ou pagamento da fatura anterior.
        parsed.entries.map((e, i) =>
          knownKeys.has(keys[i] ?? '') || (card && isInvoicePaymentLine(e.description, e.amount))
            ? { date: e.date, amount: 0 }
            : e,
        ),
        existing
          .filter((e) => e.status === 'planned' || e.status === 'settled')
          .map((e) => ({
            id: e.id,
            date: e.date,
            amount: e.type === 'income' || e.type === 'transfer_in' ? e.amount : -e.amount,
            status: e.status as 'planned' | 'settled',
            // Parcela de dívida ou carnê pode vir corrigida, com juros ou desconto.
            estimated: e.estimated || Boolean(e.debtInstallmentId || e.installmentPlanId),
            imported: Boolean(e.key),
          })),
        // Na fatura, só os itens dela entram e a data pode ser a da compra original.
        card ? { plannedDays: Infinity, settledDays: Infinity } : {},
      );
      const user = currentUser(request);
      const [rules, invoicePayCatId, [settings], spaceAccounts, spaceCards, activeDebts] =
        await Promise.all([
          rulesOf(spaceId),
          !card ? systemCategoryId(db, spaceId, 'invoice_payment') : Promise.resolve(null),
          db
            .select({ selfIdentifiers: userSettings.selfIdentifiers })
            .from(userSettings)
            .where(eq(userSettings.userId, user.id)),
          !card
            ? db
                .select({
                  id: accounts.id,
                  name: accounts.name,
                  bankCode: accounts.bankCode,
                  accountHint: accounts.accountHint,
                })
                .from(accounts)
                .where(
                  and(
                    eq(accounts.spaceId, spaceId),
                    isNull(accounts.deletedAt),
                    isNull(accounts.archivedAt),
                  ),
                )
            : Promise.resolve([]),
          !card
            ? db
                .select()
                .from(creditCards)
                .where(and(eq(creditCards.spaceId, spaceId), isNull(creditCards.deletedAt)))
            : Promise.resolve([]),
          !card
            ? db
                .select({ id: debts.id, name: debts.name, institution: debts.institution })
                .from(debts)
                .where(
                  and(
                    eq(debts.spaceId, spaceId),
                    eq(debts.status, 'active'),
                    isNull(debts.deletedAt),
                  ),
                )
            : Promise.resolve([]),
        ]);
      const selfIds = settings?.selfIdentifiers ?? { names: [], cpfFragments: [] };
      const selfNames = selfIds.names.length > 0 ? selfIds.names : [user.name];

      const classifications = parsed.entries.map((e) =>
        classifyStatementLine(
          { description: e.description, amount: e.amount },
          {
            source: card ? 'card' : 'account',
            sourceAccountId: target.kind === 'account' ? target.account.id : null,
            selfNames,
            cpfFragments: selfIds.cpfFragments,
            accounts: spaceAccounts,
            cards: spaceCards,
            debts: activeDebts,
          },
        ),
      );

      // Carrega faturas em aberto só se houver algum pagamento de fatura no extrato de conta.
      const invoiceCandidates: InvoiceCandidate[] = [];
      if (!card && classifications.some((c) => c.kind === 'invoice_payment')) {
        const t = today();
        for (const c of spaceCards) {
          const ledger = await cardLedger(db, c, t);
          for (const row of ledger.rows) {
            if (row.remaining > 0) {
              invoiceCandidates.push({
                cardId: c.id,
                cardName: c.name,
                referenceMonth: row.referenceMonth,
                dueDate: row.dueDate,
                remaining: row.remaining,
                samePaymentAccount:
                  target.kind === 'account' && c.paymentAccountId === target.account.id,
              });
            }
          }
        }
      }

      const rows: ImportRow[] = parsed.entries.map((e, i) => {
        const type = e.amount > 0 ? 'income' : 'expense';
        const key = keys[i] ?? '';
        const found = knownKeys.has(key) ? null : matches[i];
        const duplicate = knownKeys.has(key)
          ? 'exact'
          : found?.kind === 'possible'
            ? 'possible'
            : null;
        const matched = found && found.kind !== 'possible' ? byId.get(found.id) : undefined;
        const cls = classifications[i] ?? {
          kind: 'regular' as const,
          confidence: 1,
          reason: null,
          hints: {},
        };
        const invoicePayment = cls.kind === 'invoice_payment';
        const invCand =
          !card && invoicePayment && !matched
            ? matchInvoiceCandidate(
                { date: e.date, amount: e.amount, cardIdHint: cls.hints.cardId ?? null },
                invoiceCandidates,
              )
            : null;
        const rule =
          !card && invoicePayment
            ? undefined
            : matchCategoryRule(
                e.description,
                rules.filter((r) => r.categoryKind === type),
              );
        return {
          date: e.date,
          type,
          amount: Math.abs(e.amount),
          description: e.description,
          importKey: key,
          duplicate,
          categoryId: !card && invoicePayment ? invoicePayCatId : (rule?.categoryId ?? null),
          beforeInitialDate: target.kind === 'account' && e.date < target.account.initialDate,
          invoicePayment,
          classification: {
            kind: cls.kind,
            confidence: cls.confidence,
            reason: cls.reason,
            targetAccountId: cls.hints.targetAccountId ?? null,
            bankCode: cls.hints.bankCode ?? null,
            cardId: cls.hints.cardId ?? null,
            installment: cls.hints.installment ?? null,
            reserveDirection: cls.hints.reserveDirection ?? null,
            debtId: cls.hints.debtId ?? null,
            invoiceCandidate: invCand
              ? {
                  cardId: invCand.cardId,
                  cardName: invCand.cardName,
                  referenceMonth: invCand.referenceMonth,
                  remaining: invCand.remaining,
                }
              : null,
          },
          match:
            matched && found && found.kind !== 'possible'
              ? {
                  id: matched.id,
                  kind: found.kind,
                  description: matched.description,
                  date: matched.date,
                  amount: matched.amount,
                }
              : null,
        };
      });
      const exact = rows.filter((r) => r.duplicate === 'exact').length;
      const possible = rows.filter((r) => r.duplicate === 'possible').length;
      return {
        rows,
        counts: {
          total: rows.length,
          exact,
          possible,
          ready: rows.filter(
            (r) => !r.duplicate && !r.beforeInitialDate && !(card && r.invoicePayment),
          ).length,
          matched: rows.filter((r) => r.match && !r.beforeInitialDate).length,
        },
      };
    },
  );

  /** Grava os itens escolhidos como lançamentos efetivados; repetidos são ignorados. */
  app.post('/import/commit', { bodyLimit: BODY_LIMIT }, async (request): Promise<ImportResult> => {
    const spaceId = spaceIdOf(request);
    const body = importCommitBodySchema.parse(request.body ?? {});
    const target = await resolveTarget(spaceId, body);
    if (target.kind === 'account' && target.account.archivedAt) {
      throw badRequest('account_archived', `A conta "${target.account.name}" está arquivada.`);
    }
    const userId = currentUser(request).id;
    const invoiceId =
      target.kind === 'card'
        ? (await ensureInvoice(db, target.card, target.month, userId)).id
        : null;

    const invoicePayCatId =
      target.kind === 'account' ? await systemCategoryId(db, spaceId, 'invoice_payment') : null;
    const categoryIds = [
      ...new Set(body.items.flatMap((i) => (i.categoryId ? [i.categoryId] : []))),
    ];
    const kindOf = new Map<string, string>();
    for (const id of categoryIds) {
      const c = await findCategory(db, spaceId, id);
      if ((c.isSystem && c.id !== invoicePayCatId) || c.archivedAt) {
        throw badRequest('invalid_category', `A categoria "${c.name}" não pode ser usada.`);
      }
      kindOf.set(id, c.kind);
    }
    for (const item of body.items) {
      if (item.transferAccountId) {
        if (target.kind !== 'account') {
          throw badRequest('invalid_transfer', 'Transferência só vale para extrato de conta.');
        }
        if (item.transferAccountId === target.account.id) {
          throw badRequest('invalid_transfer', 'A conta de destino deve ser diferente da origem.');
        }
        await accountForEntry(db, spaceId, item.transferAccountId, item.date);
      }
      if (item.invoicePaymentTarget) {
        if (target.kind !== 'account' || item.type !== 'expense') {
          throw badRequest(
            'invalid_invoice_payment',
            'Pagamento de fatura só vale para saída em extrato de conta.',
          );
        }
        await findCard(db, spaceId, item.invoicePaymentTarget.cardId);
      }
      if (item.categoryId && kindOf.get(item.categoryId) !== item.type) {
        throw badRequest(
          'category_kind_mismatch',
          item.type === 'income'
            ? 'Use uma categoria de receita.'
            : 'Use uma categoria de despesa.',
        );
      }
    }

    // Trazer o que é de antes do início da conta: recua o início e acerta o saldo inicial
    // (saldo inicial novo = antigo − efeito dos itens anteriores), o saldo de hoje não muda.
    let startDate = target.kind === 'account' ? target.account.initialDate : '';
    let newInitialDate: string | null = null;
    if (target.kind === 'account' && body.extendStart) {
      const earlier = body.items.filter((i) => !i.matchId && i.date < startDate);
      if (earlier.length) {
        const effect = earlier.reduce(
          (s, i) => s + (i.type === 'income' ? i.amount : -i.amount),
          0,
        );
        newInitialDate = earlier.map((i) => i.date).sort()[0] as string;
        await db
          .update(accounts)
          .set({
            initialDate: newInitialDate,
            initialBalance: target.account.initialBalance - effect,
          })
          .where(eq(accounts.id, target.account.id));
        startDate = newInitialDate;
      }
    }
    const usable = body.items.filter((i) =>
      target.kind === 'account'
        ? i.date >= startDate
        : !isInvoicePaymentLine(i.description, i.type === 'income' ? i.amount : -i.amount),
    );
    const now = new Date();
    const t = today();

    // Itens que são um lançamento existente: confirma o previsto ou liga o feito à mão.
    let confirmed = 0;
    let linked = 0;
    for (const item of usable.filter((i) => i.matchId)) {
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(transactions)
          .where(
            and(
              eq(transactions.id, item.matchId as string),
              eq(transactions.spaceId, spaceId),
              target.kind === 'account'
                ? eq(transactions.accountId, target.account.id)
                : eq(transactions.invoiceId, invoiceId as string),
              inArray(
                transactions.type,
                item.type === 'income' ? ['income', 'transfer_in'] : ['expense', 'transfer_out'],
              ),
              isNull(transactions.deletedAt),
            ),
          );
        if (!row) return;
        if (row.status === 'planned') {
          if (row.transferId) {
            const legs = await transferLegs(tx, spaceId, row.transferId);
            await tx
              .update(transactions)
              .set({
                status: 'settled',
                settledAt: now,
                estimated: false,
                amount: item.amount,
                date: item.date,
              })
              .where(
                inArray(
                  transactions.id,
                  legs.map((l) => l.id),
                ),
              );
            await tx
              .update(transactions)
              .set({ importKey: item.importKey })
              .where(eq(transactions.id, row.id));
          } else {
            await tx
              .update(transactions)
              .set({
                status: 'settled',
                settledAt: now,
                estimated: false,
                amount: item.amount,
                date: item.date,
                importKey: item.importKey,
                ...(row.categoryId ? {} : { categoryId: item.categoryId ?? null }),
              })
              .where(eq(transactions.id, row.id));
            if (row.debtInstallmentId) {
              await recordInstallmentPayment(tx, {
                installmentId: row.debtInstallmentId,
                amount: item.amount,
                date: item.date,
                transactionId: row.id,
                today: t,
                userId,
              });
            }
          }
          confirmed++;
        } else if (row.status === 'settled' && !row.importKey) {
          await tx
            .update(transactions)
            .set({ importKey: item.importKey })
            .where(eq(transactions.id, row.id));
          linked++;
        }
      });
    }

    const toCreate = usable.filter((i) => !i.matchId);
    const transferItems = toCreate.filter((i) => target.kind === 'account' && i.transferAccountId);
    const invoicePayItems = toCreate.filter(
      (i) => target.kind === 'account' && !i.transferAccountId && i.invoicePaymentTarget,
    );
    const regularItems = toCreate.filter(
      (i) => !(target.kind === 'account' && (i.transferAccountId || i.invoicePaymentTarget)),
    );
    let created = 0;

    if (invoicePayItems.length && target.kind === 'account') {
      for (const item of invoicePayItems) {
        const payTarget = item.invoicePaymentTarget as { cardId: string; referenceMonth: string };
        const cardRow = await findCard(db, spaceId, payTarget.cardId);
        const inserted = await db.transaction(async (tx) => {
          const [existsKey] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.accountId, target.account.id),
                eq(transactions.importKey, item.importKey),
              ),
            )
            .limit(1);
          if (existsKey) return false;
          await payInvoice(tx, {
            spaceId,
            card: cardRow,
            month: payTarget.referenceMonth,
            accountId: target.account.id,
            amount: item.amount,
            date: item.date,
            userId,
            description: item.description,
            importKey: item.importKey,
          });
          await cardLedger(tx, cardRow, t, { to: payTarget.referenceMonth });
          return true;
        });
        if (inserted) created++;
      }
    }

    if (transferItems.length && target.kind === 'account') {
      const transferCatId = await systemCategoryId(db, spaceId, 'transfer');
      for (const item of transferItems) {
        const counterpartId = item.transferAccountId as string;
        const inserted = await db.transaction(async (tx) => {
          const [existsKey] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.accountId, target.account.id),
                eq(transactions.importKey, item.importKey),
              ),
            )
            .limit(1);
          if (existsKey) return false;
          const transferId = uuidv7();
          const outAccount = item.type === 'expense' ? target.account.id : counterpartId;
          const inAccount = item.type === 'expense' ? counterpartId : target.account.id;
          const common = {
            spaceId,
            createdBy: userId,
            status: 'settled' as const,
            amount: item.amount,
            date: item.date,
            description: item.description,
            categoryId: transferCatId,
            transferId,
            settledAt: now,
          };
          await tx.insert(transactions).values([
            {
              ...common,
              type: 'transfer_out' as const,
              accountId: outAccount,
              importKey: outAccount === target.account.id ? item.importKey : null,
            },
            {
              ...common,
              type: 'transfer_in' as const,
              accountId: inAccount,
              importKey: inAccount === target.account.id ? item.importKey : null,
            },
          ]);
          return true;
        });
        if (inserted) created++;
      }
    }

    for (let start = 0; start < regularItems.length; start += 200) {
      const chunk = regularItems.slice(start, start + 200);
      const inserted = await db
        .insert(transactions)
        .values(
          chunk.map((i) => ({
            spaceId,
            type: i.type,
            status: 'settled' as const,
            amount: i.amount,
            date: i.date,
            description: i.description,
            categoryId: i.categoryId ?? null,
            // Cartão: despesa é compra e receita é estorno, todos na fatura escolhida.
            ...(target.kind === 'account'
              ? { accountId: target.account.id }
              : { cardId: target.card.id, invoiceId, paymentMethod: 'credit' as const }),
            importKey: i.importKey,
            settledAt: now,
            createdBy: userId,
          })),
        )
        .onConflictDoNothing()
        .returning({ id: transactions.id });
      created += inserted.length;
    }

    let rulesCreated = 0;
    for (const item of body.items) {
      if (
        !item.saveRule ||
        !item.categoryId ||
        item.categoryId === invoicePayCatId ||
        item.transferAccountId
      )
        continue;
      const pattern = suggestRulePattern(item.description);
      if (pattern.length < 2) continue;
      const rule = await db
        .insert(categoryRules)
        .values({ spaceId, pattern, categoryId: item.categoryId, createdBy: userId })
        .onConflictDoNothing()
        .returning({ id: categoryRules.id });
      rulesCreated += rule.length;
    }
    return {
      created,
      confirmed,
      linked,
      skipped: body.items.length - created - confirmed - linked,
      rulesCreated,
      newInitialDate,
    };
  });

  app.get('/category-rules', async (request) => {
    const rows = await rulesOf(spaceIdOf(request));
    const items: CategoryRule[] = rows.map((r) => ({
      id: r.id,
      pattern: r.pattern,
      categoryId: r.categoryId,
      categoryName: r.categoryName,
    }));
    return { items };
  });

  app.post('/category-rules', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const body = categoryRuleBodySchema.parse(request.body ?? {});
    const category = await findCategory(db, spaceId, body.categoryId);
    if (category.isSystem || category.archivedAt) {
      throw badRequest('invalid_category', 'Escolha uma categoria comum e ativa.');
    }
    const pattern = normalizeText(body.pattern);
    const [row] = await db
      .insert(categoryRules)
      .values({ spaceId, pattern, categoryId: category.id, createdBy: currentUser(request).id })
      .onConflictDoUpdate({
        target: [categoryRules.spaceId, categoryRules.pattern],
        targetWhere: isNull(categoryRules.deletedAt),
        set: { categoryId: category.id },
      })
      .returning();
    if (!row) throw new Error('falha ao salvar regra');
    return reply.code(201).send({
      id: row.id,
      pattern: row.pattern,
      categoryId: row.categoryId,
      categoryName: category.name,
    });
  });

  app.delete('/category-rules/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const [row] = await db
      .update(categoryRules)
      .set({ deletedAt: sql`now()` })
      .where(
        and(
          eq(categoryRules.id, id),
          eq(categoryRules.spaceId, spaceId),
          isNull(categoryRules.deletedAt),
        ),
      )
      .returning({ id: categoryRules.id });
    if (!row) throw notFound('Regra');
    return reply.code(204).send();
  });
}
