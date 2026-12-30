import {
  addDays,
  addYearMonths,
  cardInstallments,
  classifyStatementLine,
  compareDates,
  explainBalanceGap,
  findShiftedInstallmentPlan,
  importKeys,
  invoicePeriod,
  isGenericRulePattern,
  isInvoicePaymentLine,
  matchCategoryRule,
  matchInvoiceCandidate,
  normalizeText,
  parseBrazilianPdfStatement,
  parseCSVStatement,
  parseOFX,
  reconcileStatement,
  replanCardInstallments,
  stripStatementBoilerplate,
  suggestRulePattern,
  trigramSimilarity,
  type ActiveCardPlanLike,
  type GapCandidate,
  type InvoiceCandidate,
} from '@finapp/core';
import {
  aiImportBatchResponseSchema,
  balanceCheckBodySchema,
  categoryRuleBodySchema,
  importCommitBodySchema,
  importPreviewBodySchema,
  spaceItemParamsSchema,
  type AiImportBatchResponse,
  type BalanceCheck,
  type CategoryRule,
  type ImportPreview,
  type ImportResult,
  type ImportRow,
} from '@finapp/shared';
import { z } from 'zod';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import {
  accounts,
  aiImportBatches,
  categories,
  categoryRules,
  creditCards,
  debts,
  installmentPlans,
  invoices,
  transactions,
  userSettings,
} from '../../db/schema';
import { badRequest, notFound } from '../../http/errors';
import { maskSensitiveText } from '../../ai';
import { AI_IMPORT_MAX_LINES, processAiImportBatch } from '../../jobs/ai-import';
import {
  extractPdfTextFromBase64,
  extractPdfTextViaOcr,
  renderPdfPagesToJpegBase64,
} from './pdf-extract';
import { currentUser } from '../../plugins/auth';
import { accountForEntry, balancesFor, findAccount, type AccountRow } from '../accounts/service';
import {
  cardConfig,
  cardForEntry,
  cardLedger,
  ensureInvoice,
  findCard,
  payInvoice,
} from '../cards/service';
import { findCategory, systemCategoryId } from '../categories/routes';
import { recordLearnedMemory } from '../ai-memory/service';
import { insertDebt, recordInstallmentPayment } from '../debts/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { assertContact, transferLegs } from '../transactions/service';

const BODY_LIMIT = 5 * 1024 * 1024;
/** Janela de busca de lançamentos existentes (o previsto pode estar até 10 dias longe). */
const MATCH_WINDOW_DAYS = 10;

/** Importação de extrato (OFX/CSV) com deduplicação e regras de categoria. */
export function importRoutes(
  app: FastifyInstance,
  { db, today, ai, enqueueAiImport }: SpaceContext,
) {
  const signedAmount = (type: string, amount: number) => {
    if (type === 'adjustment') return amount;
    return type === 'income' || type === 'transfer_in' ? amount : -amount;
  };

  /** Compara saldo do banco com o do app numa data e explica a diferença (12.5). */
  const buildBalanceCheck = async (
    spaceId: string,
    account: AccountRow,
    bankBalance: number,
    refDate: string,
    source: 'ofx' | 'manual',
    opts: {
      projectedDelta?: number;
      excludePlannedIds?: Set<string>;
      statementKeys?: Set<string>;
      beforeInitialCandidates?: GapCandidate[];
    } = {},
  ): Promise<BalanceCheck> => {
    const bal = (await balancesFor(db, spaceId, [account], refDate, refDate)).get(account.id);
    const appBalance = bal?.current ?? 0;
    const projectedAppBalance = appBalance + (opts.projectedDelta ?? 0);
    const gap = bankBalance - projectedAppBalance;
    if (gap === 0) {
      return {
        bankBalance,
        date: refDate,
        source,
        appBalance,
        projectedAppBalance,
        gap: 0,
        explanations: [],
      };
    }

    const [plannedRows, settledRows] = await Promise.all([
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          type: transactions.type,
          amount: transactions.amount,
          description: transactions.description,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.accountId, account.id),
            eq(transactions.status, 'planned'),
            lte(transactions.date, refDate),
            isNull(transactions.deletedAt),
          ),
        ),
      db
        .select({
          id: transactions.id,
          date: transactions.date,
          type: transactions.type,
          amount: transactions.amount,
          description: transactions.description,
          importKey: transactions.importKey,
        })
        .from(transactions)
        .where(
          and(
            eq(transactions.spaceId, spaceId),
            eq(transactions.accountId, account.id),
            eq(transactions.status, 'settled'),
            gte(transactions.date, addDays(refDate, -60)),
            lte(transactions.date, refDate),
            isNull(transactions.deletedAt),
          ),
        ),
    ]);

    const candidates: GapCandidate[] = [];
    for (const p of plannedRows) {
      if (opts.excludePlannedIds?.has(p.id)) continue;
      const effect = signedAmount(p.type, p.amount);
      candidates.push({
        id: p.id,
        kind: 'planned',
        date: p.date,
        description: p.description,
        amount: Math.abs(p.amount),
        effect,
      });
    }

    // Identifica prováveis duplicados (mesma data, tipo e valor) e efetivados fora do extrato.
    const seenSig = new Set<string>();
    for (const s of settledRows) {
      const sig = `${s.date}|${s.type}|${s.amount}`;
      const isDup = seenSig.has(sig);
      seenSig.add(sig);
      const inStatement = Boolean(s.importKey && opts.statementKeys?.has(s.importKey));
      if (!isDup && inStatement) continue;
      const effect = -signedAmount(s.type, s.amount);
      candidates.push({
        id: s.id,
        kind: isDup ? 'possible_duplicate' : 'extra_settled',
        date: s.date,
        description: s.description,
        amount: Math.abs(s.amount),
        effect,
      });
    }

    if (opts.beforeInitialCandidates?.length) {
      candidates.push(...opts.beforeInitialCandidates);
    }

    return {
      bankBalance,
      date: refDate,
      source,
      appBalance,
      projectedAppBalance,
      gap,
      explanations: explainBalanceGap(gap, candidates),
    };
  };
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
      let parsed;
      if (body.format === 'ofx') {
        parsed = parseOFX(body.content);
      } else if (body.format === 'csv') {
        parsed = parseCSVStatement(body.content, { invert: body.invert });
      } else if (body.format === 'image') {
        if (!ai?.isEnabled() || !ai.extractPdfImageRows) {
          throw badRequest(
            'ai_disabled',
            'A leitura de extratos por imagem precisa do assistente ativado.',
          );
        }
        const year = Number(today().slice(0, 4));
        const imgRows = await ai.extractPdfImageRows([body.content], {
          referenceYear: year,
          isCard: card,
        });
        if (imgRows.length === 0) {
          throw badRequest(
            'invalid_statement',
            'Nenhum lançamento legível encontrado na imagem. Envie um print mais nítido da lista de movimentações.',
          );
        }
        parsed = {
          entries: imgRows.map((r) => ({
            date: r.date,
            description: r.description,
            amount: r.signedAmountCents,
            fitId: null,
          })),
          ledgerBalance: null,
          error: null,
        };
      } else {
        let pdfText: string;
        try {
          pdfText = await extractPdfTextFromBase64(body.content);
        } catch {
          throw badRequest('invalid_statement', 'Não foi possível ler este arquivo PDF.');
        }
        const year = Number(today().slice(0, 4));
        parsed = parseBrazilianPdfStatement(pdfText, year, { invert: body.invert });
        let ocrText = '';
        if (parsed.entries.length === 0 && pdfText.trim().length < 20) {
          ocrText = await extractPdfTextViaOcr(body.content, 4);
          if (ocrText.trim().length > 0) {
            parsed = parseBrazilianPdfStatement(ocrText, year, { invert: body.invert });
          }
        }
        const effectiveText = pdfText.trim().length >= 20 ? pdfText : ocrText;
        if (parsed.entries.length === 0 && ai?.isEnabled() && effectiveText.trim().length >= 20) {
          const aiRows = await ai.extractPdfRows(maskSensitiveText(effectiveText));
          parsed = {
            entries: aiRows.map((r) => ({
              date: r.date,
              description: r.description,
              amount: r.signedAmountCents,
              fitId: null,
            })),
            ledgerBalance: null,
            error: null,
          };
        }
        if (parsed.entries.length === 0 && ai?.isEnabled() && ai.extractPdfImageRows) {
          const pages = await renderPdfPagesToJpegBase64(body.content, 3);
          if (pages.length > 0) {
            const imgRows = await ai.extractPdfImageRows(pages, {
              referenceYear: year,
              isCard: card,
            });
            parsed = {
              entries: imgRows.map((r) => ({
                date: r.date,
                description: r.description,
                amount: r.signedAmountCents,
                fitId: null,
              })),
              ledgerBalance: null,
              error: null,
            };
          }
        }
        if (parsed.entries.length === 0) {
          throw badRequest(
            'invalid_statement',
            pdfText.trim().length < 20 && !ai?.isEnabled()
              ? 'Este PDF parece ser uma imagem sem texto selecionável e o assistente está desativado. Exporte em OFX/CSV ou ative o assistente.'
              : 'Nenhum lançamento reconhecido no PDF. Se for um extrato em imagem da Caixa, tente enviar também um print nítido ou exportar em OFX/CSV.',
          );
        }
      }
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
              accountId: transactions.accountId,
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
      // Previstos não-transferência de outras contas (ex.: Juros de obra previsto no Nubank, debitado na Caixa).
      const otherAccountPlanned =
        target.kind === 'account' && from && to
          ? await db
              .select({
                id: transactions.id,
                accountId: transactions.accountId,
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
                  eq(transactions.spaceId, spaceId),
                  ne(transactions.accountId, target.account.id),
                  eq(transactions.status, 'planned'),
                  isNull(transactions.invoiceId),
                  isNull(transactions.transferId),
                  isNull(transactions.deletedAt),
                  gte(transactions.date, addDays(from, -MATCH_WINDOW_DAYS)),
                  lte(transactions.date, addDays(to, MATCH_WINDOW_DAYS)),
                  inArray(transactions.type, ['income', 'expense']),
                ),
              )
          : [];
      // Chaves já importadas, inclusive de lançamentos excluídos: o que foi apagado não volta.
      // Para cartão, o escopo é a fatura (`invoice_id`), pois bancos reutilizam FITID em parcelas e estornos.
      const knownKeys = new Set(
        target.kind === 'card' && !target.invoice
          ? []
          : (
              await db
                .select({ key: transactions.importKey })
                .from(transactions)
                .where(
                  and(
                    target.kind === 'account'
                      ? eq(transactions.accountId, target.account.id)
                      : eq(transactions.invoiceId, target.invoice?.id as string),
                    inArray(transactions.importKey, keys),
                  ),
                )
            ).flatMap((r) => (r.key ? [r.key] : [])),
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
                  parentAccountId: accounts.parentAccountId,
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
      const isUnregisteredOwnIncome = (
        type: 'income' | 'expense',
        cls: {
          kind: string;
          hints: { targetAccountId?: string | undefined; bankCode?: string | undefined };
        },
      ) =>
        type === 'income' &&
        cls.kind === 'own_transfer' &&
        !cls.hints.targetAccountId &&
        Boolean(cls.hints.bankCode);

      // Quando o extrato não informa o banco de origem/destino (ex.: Caixa, PagBank, Mercado Pago),
      // procura uma contrapartida exata em outra conta dentro de ±3 dias para preencher a conta.
      if (
        target.kind === 'account' &&
        from &&
        to &&
        classifications.some((c) => c.kind === 'own_transfer' && !c.hints.targetAccountId)
      ) {
        const otherSettled = await db
          .select({
            accountId: transactions.accountId,
            date: transactions.date,
            type: transactions.type,
            amount: transactions.amount,
          })
          .from(transactions)
          .where(
            and(
              eq(transactions.spaceId, spaceId),
              ne(transactions.accountId, target.account.id),
              eq(transactions.status, 'settled'),
              isNull(transactions.deletedAt),
              isNull(transactions.invoiceId),
              gte(transactions.date, addDays(from, -3)),
              lte(transactions.date, addDays(to, 3)),
            ),
          );
        const accById = new Map(spaceAccounts.map((a) => [a.id, a]));
        for (let i = 0; i < classifications.length; i++) {
          const cls = classifications[i];
          const entry = parsed.entries[i];
          if (!cls || !entry || cls.kind !== 'own_transfer' || cls.hints.targetAccountId) continue;
          const absAmount = Math.abs(entry.amount);
          const wantedTypes =
            entry.amount > 0 ? ['expense', 'transfer_out'] : ['income', 'transfer_in'];
          const entryTime = Date.parse(`${entry.date}T00:00:00Z`);
          const matchedAccIds = new Set<string>();
          for (const cand of otherSettled) {
            if (!cand.accountId || !accById.has(cand.accountId)) continue;
            if (cand.amount !== absAmount || !wantedTypes.includes(cand.type)) continue;
            const days = Math.abs(Date.parse(`${cand.date}T00:00:00Z`) - entryTime) / 86_400_000;
            if (days <= 3) matchedAccIds.add(cand.accountId);
          }
          if (matchedAccIds.size === 1) {
            const matchedId = [...matchedAccIds][0] as string;
            const matchedAccount = accById.get(matchedId);
            if (matchedAccount) {
              cls.hints.targetAccountId = matchedAccount.id;
              cls.reason = `Reconhecido como transferência ${
                entry.amount > 0 ? 'da' : 'para a'
              } conta ${matchedAccount.name} (mesmo valor encontrado no extrato dela).`;
            }
          }
        }
      }

      const allCandidates = [...existing, ...otherAccountPlanned];
      const byId = new Map(allCandidates.map((e) => [e.id, e]));
      // Conciliação: só itens novos (não importados antes) procuram o lançamento existente.
      const matches = reconcileStatement(
        // Valor 0 nunca casa: já importado, ou pagamento da fatura anterior.
        parsed.entries.map((e, i) => {
          const cls = classifications[i];
          const skip =
            knownKeys.has(keys[i] ?? '') || (card && isInvoicePaymentLine(e.description, e.amount));
          return {
            date: e.date,
            amount: skip ? 0 : e.amount,
            description: e.description,
            isSalaryPortability:
              !card && e.amount > 0 && Boolean(cls && isUnregisteredOwnIncome('income', cls)),
          };
        }),
        [
          ...existing
            .filter((e) => e.status === 'planned' || e.status === 'settled')
            .map((e) => ({
              id: e.id,
              date: e.date,
              amount: e.type === 'income' || e.type === 'transfer_in' ? e.amount : -e.amount,
              status: e.status as 'planned' | 'settled',
              description: e.description,
              isDebt: Boolean(e.debtInstallmentId),
              isInstallment: Boolean(e.installmentPlanId),
              otherAccount: false,
              // Parcela de dívida ou carnê pode vir corrigida, com juros ou desconto.
              estimated: e.estimated || Boolean(e.debtInstallmentId || e.installmentPlanId),
              imported: Boolean(e.key),
            })),
          ...otherAccountPlanned.map((e) => ({
            id: e.id,
            date: e.date,
            amount: e.type === 'income' ? e.amount : -e.amount,
            status: 'planned' as const,
            description: e.description,
            isDebt: Boolean(e.debtInstallmentId),
            otherAccount: true,
            estimated: e.estimated || Boolean(e.debtInstallmentId || e.installmentPlanId),
            imported: Boolean(e.key),
          })),
        ],
        // Na fatura, só os itens dela entram e a data pode ser a da compra original.
        card ? { plannedDays: Infinity, settledDays: Infinity } : {},
      );

      // Para `reserve_move` em extrato de conta, tenta identificar a caixinha (nome, histórico ou única; 13.1).
      if (target.kind === 'account' && classifications.some((c) => c.kind === 'reserve_move')) {
        const pockets = spaceAccounts.filter((a) => a.parentAccountId === target.account.id);
        if (pockets.length > 0) {
          const pocketIds = new Set(pockets.map((p) => p.id));
          const histRows = await db.execute(sql`
            SELECT t1.description AS "description", t2.account_id AS "pocketId"
            FROM transactions t1
            INNER JOIN transactions t2
              ON t2.transfer_id = t1.transfer_id AND t2.id <> t1.id
            WHERE t1.space_id = ${spaceId}
              AND t1.account_id = ${target.account.id}
              AND t1.transfer_id IS NOT NULL
              AND t1.deleted_at IS NULL
              AND t2.deleted_at IS NULL
              AND t2.account_id IN (${sql.join(
                pockets.map((p) => sql`${p.id}`),
                sql`, `,
              )})
            ORDER BY t1.date DESC
            LIMIT 200
          `);
          const histList = histRows.rows as { description: string; pocketId: string | null }[];
          for (let i = 0; i < classifications.length; i++) {
            const c = classifications[i];
            const entry = parsed.entries[i];
            if (!c || !entry || c.kind !== 'reserve_move' || c.hints.targetAccountId) continue;
            const norm = normalizeText(entry.description);
            const byName = pockets.find(
              (p) =>
                (p.name.length >= 3 && norm.includes(normalizeText(p.name))) ||
                (p.accountHint &&
                  p.accountHint.length >= 3 &&
                  norm.includes(normalizeText(p.accountHint))),
            );
            if (byName) {
              c.hints.targetAccountId = byName.id;
              continue;
            }
            // Histórico em memória: transferência anterior semelhante desta conta para uma caixinha.
            let bestPocket: string | null = null;
            let bestScore = 0;
            for (const h of histList) {
              if (!h.pocketId || !pocketIds.has(h.pocketId)) continue;
              const score = trigramSimilarity(h.description, entry.description);
              if (score >= 0.5 && score > bestScore) {
                bestScore = score;
                bestPocket = h.pocketId;
              }
            }
            if (bestPocket) {
              c.hints.targetAccountId = bestPocket;
            } else if (pockets.length === 1 && pockets[0]) {
              c.hints.targetAccountId = pockets[0].id;
            }
          }
        }
      }

      // Carrega faturas em aberto só se houver algum pagamento de fatura no extrato de conta.
      const invoiceCandidates: InvoiceCandidate[] = [];
      if (!card && classifications.some((c) => c.kind === 'invoice_payment')) {
        const t = today();
        const ledgers = await Promise.all(spaceCards.map((c) => cardLedger(db, c, t)));
        spaceCards.forEach((c, idx) => {
          const ledger = ledgers[idx];
          if (!ledger) return;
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
        });
      }

      // Carrega parcelamentos ativos do cartão se houver linhas `card_installment` na fatura (12.4).
      const activeCardPlans: ActiveCardPlanLike[] = [];
      if (card && classifications.some((c) => c.kind === 'card_installment')) {
        const planRows = await db
          .select()
          .from(installmentPlans)
          .where(
            and(
              eq(installmentPlans.spaceId, spaceId),
              eq(installmentPlans.cardId, target.card.id),
              eq(installmentPlans.status, 'active'),
              isNull(installmentPlans.deletedAt),
            ),
          );
        if (planRows.length) {
          const planIds = planRows.map((p) => p.id);
          const entryRows = await db
            .select({
              planId: transactions.installmentPlanId,
              number: transactions.installmentNumber,
              amount: transactions.amount,
              anticipated: transactions.anticipated,
              referenceMonth: invoices.referenceMonth,
            })
            .from(transactions)
            .innerJoin(invoices, eq(invoices.id, transactions.invoiceId))
            .where(
              and(inArray(transactions.installmentPlanId, planIds), isNull(transactions.deletedAt)),
            );
          for (const p of planRows) {
            activeCardPlans.push({
              id: p.id,
              description: p.description,
              installments: p.installments,
              entries: entryRows
                .filter((r) => r.planId === p.id && r.number !== null)
                .map((r) => ({
                  number: r.number as number,
                  amount: r.amount,
                  invoiceMonth: r.referenceMonth,
                  anticipated: r.anticipated,
                })),
            });
          }
        }
      }

      const preliminary = parsed.entries.map((e, i) => {
        const type = e.amount > 0 ? ('income' as const) : ('expense' as const);
        const key = keys[i] ?? '';
        const found = knownKeys.has(key) ? null : matches[i];
        const duplicate = knownKeys.has(key)
          ? ('exact' as const)
          : found?.kind === 'possible'
            ? ('possible' as const)
            : null;
        const matched = found && found.kind !== 'possible' ? byId.get(found.id) : undefined;
        const cls = classifications[i] ?? {
          kind: 'regular' as const,
          confidence: 1,
          reason: null,
          hints: {},
        };
        const invoicePayment = cls.kind === 'invoice_payment';
        const sourceCardHint =
          !card && invoicePayment && !cls.hints.cardId && target.kind === 'account'
            ? (spaceCards.find((c) => {
                const cn = normalizeText(c.name);
                const an = normalizeText(target.account.name);
                return cn.length >= 3 && an.length >= 3 && (an.includes(cn) || cn.includes(an));
              })?.id ?? null)
            : null;
        const invCand =
          !card && invoicePayment && !matched
            ? matchInvoiceCandidate(
                {
                  date: e.date,
                  amount: e.amount,
                  cardIdHint: cls.hints.cardId ?? sourceCardHint,
                },
                invoiceCandidates,
              )
            : null;
        const shiftedPlan =
          card && cls.kind === 'card_installment' && cls.hints.installment && !matched && !duplicate
            ? findShiftedInstallmentPlan(
                { ...cls.hints.installment, amount: e.amount },
                target.month,
                activeCardPlans,
              )
            : null;
        const lookupDesc = cls.hints.installment?.cleanDescription ?? e.description;
        const rule =
          !card && invoicePayment
            ? undefined
            : matchCategoryRule(
                lookupDesc,
                rules.filter((r) => r.categoryKind === type),
              );
        return {
          e,
          type,
          key,
          found,
          duplicate,
          matched,
          cls,
          invoicePayment,
          invCand,
          shiftedPlan,
          lookupDesc,
          rule,
        };
      });

      // Categorização por histórico sobre descrição limpa (sem prefixos bancários como "Transferência enviada pelo Pix").
      type HistoryHit = NonNullable<ImportRow['historySuggestion']>;
      const historyCache = new Map<string, HistoryHit | null>();
      const neededTypes = new Set<'income' | 'expense'>();
      const toLookup: { cacheKey: string; type: 'income' | 'expense'; cleanDesc: string }[] = [];
      for (const item of preliminary) {
        if (
          item.rule ||
          item.invoicePayment ||
          item.duplicate === 'exact' ||
          item.matched ||
          (item.cls.kind === 'own_transfer' && !isUnregisteredOwnIncome(item.type, item.cls))
        ) {
          continue;
        }
        const cleanDesc = stripStatementBoilerplate(item.lookupDesc);
        if (cleanDesc.length < 3 || isGenericRulePattern(cleanDesc)) continue;
        const cacheKey = `${item.type}|${item.lookupDesc.trim().toLowerCase()}`;
        if (!historyCache.has(cacheKey)) {
          historyCache.set(cacheKey, null);
          neededTypes.add(item.type);
          toLookup.push({ cacheKey, type: item.type, cleanDesc });
        }
      }
      if (toLookup.length > 0) {
        const histByType = new Map<
          'income' | 'expense',
          {
            categoryId: string;
            categoryName: string;
            description: string;
            clean: string;
            tokens: Set<string>;
          }[]
        >();
        const meaningfulTokens = (clean: string) =>
          new Set(
            clean
              .replace(/[^a-z0-9]+/g, ' ')
              .split(/\s+/)
              .filter((t) => t.length >= 3 && !/^\d+$/.test(t)),
          );
        await Promise.all(
          [...neededTypes].map(async (type) => {
            const rowsHist = await db
              .select({
                categoryId: categories.id,
                categoryName: categories.name,
                description: transactions.description,
              })
              .from(transactions)
              .innerJoin(categories, eq(categories.id, transactions.categoryId))
              .where(
                and(
                  eq(transactions.spaceId, spaceId),
                  isNull(transactions.deletedAt),
                  eq(transactions.type, type),
                  eq(transactions.status, 'settled'),
                  isNull(categories.deletedAt),
                  isNull(categories.archivedAt),
                  eq(categories.isSystem, false),
                ),
              )
              .orderBy(desc(transactions.date))
              .limit(500);
            histByType.set(
              type,
              rowsHist
                .map((r) => {
                  const clean = stripStatementBoilerplate(r.description);
                  return {
                    categoryId: r.categoryId,
                    categoryName: r.categoryName,
                    description: r.description,
                    clean,
                    tokens: meaningfulTokens(clean),
                  };
                })
                .filter((r) => r.clean.length >= 3 && !isGenericRulePattern(r.clean)),
            );
          }),
        );
        for (const { cacheKey, type, cleanDesc } of toLookup) {
          const candidates = histByType.get(type) ?? [];
          const qTokens = meaningfulTokens(cleanDesc);
          let best:
            | {
                categoryId: string;
                categoryName: string;
                matchedDescription: string;
                similarity: number;
              }
            | undefined;
          const catCounts = new Map<string, number>();
          for (const cand of candidates) {
            const sim = trigramSimilarity(cleanDesc, cand.clean);
            if (sim < 0.55) continue;
            let sharedToken = false;
            for (const t of qTokens) {
              if (cand.tokens.has(t)) {
                sharedToken = true;
                break;
              }
            }
            if (!sharedToken && sim < 0.65) continue;
            catCounts.set(cand.categoryId, (catCounts.get(cand.categoryId) ?? 0) + 1);
            if (!best || sim > best.similarity) {
              best = {
                categoryId: cand.categoryId,
                categoryName: cand.categoryName,
                matchedDescription: cand.description,
                similarity: sim,
              };
            }
          }
          if (best) {
            const count = catCounts.get(best.categoryId) ?? 1;
            historyCache.set(cacheKey, {
              ...best,
              matchCount: count,
              suggestRule: count >= 3,
            });
          }
        }
      }

      const rows: ImportRow[] = preliminary.map(
        ({
          e,
          type,
          key,
          found,
          duplicate,
          matched,
          cls,
          invoicePayment,
          invCand,
          shiftedPlan,
          lookupDesc,
          rule,
        }) => {
          const hist =
            !rule &&
            !invoicePayment &&
            !matched &&
            (cls.kind !== 'own_transfer' || isUnregisteredOwnIncome(type, cls))
              ? (historyCache.get(`${type}|${lookupDesc.trim().toLowerCase()}`) ?? null)
              : null;
          return {
            date: e.date,
            type,
            amount: Math.abs(e.amount),
            description: e.description,
            importKey: key,
            duplicate,
            categoryId:
              !card && invoicePayment
                ? invoicePayCatId
                : (rule?.categoryId ?? hist?.categoryId ?? null),
            historySuggestion: hist,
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
              shiftedPlan,
            },
            match:
              matched && found && found.kind !== 'possible'
                ? {
                    id: matched.id,
                    kind: found.kind,
                    description: matched.description,
                    date: matched.date,
                    amount: matched.amount,
                    accountName:
                      target.kind === 'account' &&
                      matched.accountId &&
                      matched.accountId !== target.account.id
                        ? (spaceAccounts.find((a) => a.id === matched.accountId)?.name ?? null)
                        : null,
                  }
                : null,
          };
        },
      );
      const exact = rows.filter((r) => r.duplicate === 'exact').length;
      const possible = rows.filter((r) => r.duplicate === 'possible').length;
      let balanceCheck: BalanceCheck | null = null;
      if (target.kind === 'account' && parsed.ledgerBalance) {
        const refDate = parsed.ledgerBalance.date ?? (to || today());
        const excludePlannedIds = new Set<string>();
        let projectedDelta = 0;
        const beforeInitialCandidates: GapCandidate[] = [];
        for (const r of rows) {
          const signed = r.type === 'income' ? r.amount : -r.amount;
          if (r.beforeInitialDate && !r.duplicate) {
            beforeInitialCandidates.push({
              id: `before:${r.importKey}`,
              kind: 'before_initial',
              date: r.date,
              description: r.description,
              amount: r.amount,
              effect: signed,
            });
            continue;
          }
          if (r.duplicate || r.date > refDate) continue;
          if (r.match?.kind === 'settled') continue;
          if (r.match?.kind === 'planned') excludePlannedIds.add(r.match.id);
          projectedDelta += signed;
        }
        balanceCheck = await buildBalanceCheck(
          spaceId,
          target.account,
          parsed.ledgerBalance.amount,
          refDate,
          'ofx',
          {
            projectedDelta,
            excludePlannedIds,
            statementKeys: new Set(keys),
            beforeInitialCandidates,
          },
        );
      }
      let aiBatchId: string | null = null;
      if (ai?.isEnabled()) {
        const unknownLines = rows
          .filter(
            (r) =>
              !r.duplicate &&
              !r.beforeInitialDate &&
              !r.match &&
              !r.invoicePayment &&
              !r.categoryId &&
              (r.classification?.kind === 'regular' ||
                (r.type === 'income' &&
                  r.classification?.kind === 'own_transfer' &&
                  !r.classification.targetAccountId &&
                  Boolean(r.classification.bankCode))),
          )
          .slice(0, AI_IMPORT_MAX_LINES)
          .map((r) => ({
            id: r.importKey,
            description: r.description,
            amount: r.amount,
            type: r.type,
            date: r.date,
          }));
        if (unknownLines.length > 0) {
          const userId = currentUser(request).id;
          const [batch] = await db
            .insert(aiImportBatches)
            .values({ spaceId, status: 'pending' })
            .returning({ id: aiImportBatches.id });
          if (batch) {
            aiBatchId = batch.id;
            const jobPayload = { batchId: batch.id, spaceId, userId, lines: unknownLines };
            if (enqueueAiImport) {
              void enqueueAiImport(jobPayload).catch(() =>
                setImmediate(() => void processAiImportBatch(db, ai, jobPayload)),
              );
            } else {
              setImmediate(() => void processAiImportBatch(db, ai, jobPayload));
            }
          }
        }
      }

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
        balanceCheck,
        ...(aiBatchId ? { aiBatchId } : {}),
      };
    },
  );

  /** Consulta o andamento/resultado de um lote assíncrono de sugestões da IA (15.4). */
  app.get('/import/suggestions/:batchId', async (request): Promise<AiImportBatchResponse> => {
    const spaceId = spaceIdOf(request);
    const { batchId } = z.object({ batchId: z.uuid() }).parse(request.params);
    const [batch] = await db
      .select()
      .from(aiImportBatches)
      .where(and(eq(aiImportBatches.id, batchId), eq(aiImportBatches.spaceId, spaceId)))
      .limit(1);
    if (!batch) throw notFound('Lote de sugestões');
    return aiImportBatchResponseSchema.parse({
      id: batch.id,
      status: batch.status,
      suggestions: batch.resultJson?.suggestions ?? [],
    });
  });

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
    const expenseImportKeys = new Set(
      body.items.filter((i) => i.type === 'expense').map((i) => i.importKey),
    );
    for (const item of body.items) {
      if (item.transferAccountId) {
        if (target.kind !== 'account') {
          throw badRequest('invalid_transfer', 'Transferência só vale para extrato de conta.');
        }
        if (item.transferAccountId === target.account.id) {
          throw badRequest('invalid_transfer', 'A conta de destino deve ser diferente da origem.');
        }
        if (body.extendCounterpartStart) {
          const dest = await findAccount(db, spaceId, item.transferAccountId);
          if (dest.archivedAt) {
            throw badRequest('account_archived', `A conta "${dest.name}" está arquivada.`);
          }
        } else {
          await accountForEntry(db, spaceId, item.transferAccountId, item.date);
        }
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
      if (item.specialAction) {
        if (item.specialAction.reimbursesImportKey) {
          if (item.specialAction.kind !== 'reimbursement' || item.type !== 'income') {
            throw badRequest(
              'invalid_reimbursement',
              'Reembolso precisa ser uma entrada vinculada a uma despesa.',
            );
          }
          if (!expenseImportKeys.has(item.specialAction.reimbursesImportKey)) {
            throw badRequest(
              'invalid_reimbursement',
              'Despesa original do reembolso não está selecionada neste extrato.',
            );
          }
        }
        if (item.specialAction.reimbursesTransactionId) {
          const [orig] = await db
            .select({ id: transactions.id, type: transactions.type })
            .from(transactions)
            .where(
              and(
                eq(transactions.id, item.specialAction.reimbursesTransactionId),
                eq(transactions.spaceId, spaceId),
                isNull(transactions.deletedAt),
              ),
            )
            .limit(1);
          if (!orig || orig.type !== 'expense') {
            throw badRequest(
              'invalid_reimbursement',
              'Despesa original do reembolso não encontrada neste espaço.',
            );
          }
        }
        if (item.specialAction.linkedTransactionId) {
          const [linked] = await db
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                eq(transactions.id, item.specialAction.linkedTransactionId),
                eq(transactions.spaceId, spaceId),
                isNull(transactions.deletedAt),
              ),
            )
            .limit(1);
          if (!linked) {
            throw badRequest('invalid_link', 'Lançamento vinculado não encontrado neste espaço.');
          }
        }
      }
      if (
        (item.installmentPlan || item.replanPlan) &&
        (target.kind !== 'card' || item.type !== 'expense')
      ) {
        throw badRequest(
          'invalid_installment_plan',
          'Parcelamento na importação só vale para compras em fatura de cartão.',
        );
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

    const now = new Date();
    const t = today();
    const learnedMemories: { content: string; kind: 'rule_note' | 'habit' }[] = [];

    const { created, confirmed, linked, rulesCreated, newInitialDate } = await db.transaction(
      async (tx) => {
        // Trazer o que é de antes do início da conta: recua o início e acerta o saldo inicial
        // (saldo inicial novo = antigo − efeito dos itens anteriores), o saldo de hoje não muda.
        // Ignora importKeys já existentes para ser 100% idempotente em reenvios.
        let startDate = target.kind === 'account' ? target.account.initialDate : '';
        let newInitialDate: string | null = null;
        if (target.kind === 'account' && body.extendStart) {
          const candidates = body.items.filter((i) => !i.matchId && i.date < startDate);
          if (candidates.length) {
            const existingEarlyKeys = new Set(
              (
                await tx
                  .select({ key: transactions.importKey })
                  .from(transactions)
                  .where(
                    and(
                      eq(transactions.accountId, target.account.id),
                      inArray(
                        transactions.importKey,
                        candidates.map((i) => i.importKey),
                      ),
                    ),
                  )
              ).flatMap((r) => (r.key ? [r.key] : [])),
            );
            const earlier = candidates.filter((i) => !existingEarlyKeys.has(i.importKey));
            if (earlier.length) {
              const effect = earlier.reduce(
                (s, i) => s + (i.type === 'income' ? i.amount : -i.amount),
                0,
              );
              newInitialDate = earlier.map((i) => i.date).sort()[0] as string;
              await tx
                .update(accounts)
                .set({
                  initialDate: newInitialDate,
                  initialBalance: target.account.initialBalance - effect,
                })
                .where(eq(accounts.id, target.account.id));
              startDate = newInitialDate;
            }
          }
        }
        const usable = body.items.filter((i) =>
          target.kind === 'account'
            ? i.date >= startDate
            : !isInvoicePaymentLine(i.description, i.type === 'income' ? i.amount : -i.amount),
        );

        // Itens que são um lançamento existente: confirma o previsto ou liga o feito à mão.
        const txIdByImportKey = new Map<string, string>();
        let confirmed = 0;
        let linked = 0;
        for (const item of usable.filter((i) => i.matchId)) {
          txIdByImportKey.set(item.importKey, item.matchId as string);
          const [row] = await tx
            .select()
            .from(transactions)
            .where(
              and(
                eq(transactions.id, item.matchId as string),
                eq(transactions.spaceId, spaceId),
                target.kind === 'account'
                  ? or(
                      eq(transactions.accountId, target.account.id),
                      and(
                        eq(transactions.status, 'planned'),
                        isNull(transactions.invoiceId),
                        isNull(transactions.transferId),
                      ),
                    )
                  : eq(transactions.invoiceId, invoiceId as string),
                inArray(
                  transactions.type,
                  item.type === 'income' ? ['income', 'transfer_in'] : ['expense', 'transfer_out'],
                ),
                isNull(transactions.deletedAt),
              ),
            );
          if (!row) continue;
          const [keyConflict] = await tx
            .select({ id: transactions.id })
            .from(transactions)
            .where(
              and(
                target.kind === 'account'
                  ? eq(transactions.accountId, target.account.id)
                  : eq(transactions.invoiceId, invoiceId as string),
                eq(transactions.importKey, item.importKey),
                ne(transactions.id, row.id),
              ),
            )
            .limit(1);
          const safeImportKey = keyConflict ? undefined : item.importKey;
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
              if (safeImportKey) {
                await tx
                  .update(transactions)
                  .set({ importKey: safeImportKey })
                  .where(eq(transactions.id, row.id));
              }
            } else {
              await tx
                .update(transactions)
                .set({
                  ...(target.kind === 'account' ? { accountId: target.account.id } : {}),
                  status: 'settled',
                  settledAt: now,
                  estimated: false,
                  amount: item.amount,
                  date: item.date,
                  ...(safeImportKey ? { importKey: safeImportKey } : {}),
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
          } else if (row.status === 'settled' && !row.importKey && safeImportKey) {
            await tx
              .update(transactions)
              .set({
                importKey: safeImportKey,
                ...(target.kind === 'card' && row.installmentPlanId ? { amount: item.amount } : {}),
              })
              .where(eq(transactions.id, row.id));
            linked++;
          }
        }

        const toCreate = usable.filter((i) => !i.matchId);
        const transferItems = toCreate.filter(
          (i) => target.kind === 'account' && i.transferAccountId,
        );
        const invoicePayItems = toCreate.filter(
          (i) => target.kind === 'account' && !i.transferAccountId && i.invoicePaymentTarget,
        );
        const loanItems = toCreate.filter(
          (i) =>
            target.kind === 'account' &&
            !i.transferAccountId &&
            !i.invoicePaymentTarget &&
            (i.specialAction?.kind === 'loan_given' || i.specialAction?.kind === 'loan_received'),
        );
        const replanItems = toCreate.filter((i) => target.kind === 'card' && i.replanPlan);
        const planItems = toCreate.filter(
          (i) => target.kind === 'card' && !i.replanPlan && i.installmentPlan,
        );
        const regularItems = toCreate.filter(
          (i) =>
            !(
              target.kind === 'account' &&
              (i.transferAccountId ||
                i.invoicePaymentTarget ||
                i.specialAction?.kind === 'loan_given' ||
                i.specialAction?.kind === 'loan_received')
            ) && !(target.kind === 'card' && (i.replanPlan || i.installmentPlan)),
        );
        let created = 0;

        // Fatura de cartão: reposiciona parcelamentos deslocados e liga `import_key` na parcela atual (12.4).
        if (replanItems.length && target.kind === 'card') {
          const invRows = await tx
            .select()
            .from(invoices)
            .where(and(eq(invoices.cardId, target.card.id), isNull(invoices.deletedAt)));
          const byMonth = new Map(invRows.map((r) => [r.referenceMonth, r]));
          const overrides = (ym: string) => {
            const r = byMonth.get(ym);
            return r
              ? { closingDate: r.closingDateOverride, dueDate: r.dueDateOverride }
              : undefined;
          };
          for (const item of replanItems) {
            const rp = item.replanPlan as { planId: string; number: number };
            const [existsKey] = await tx
              .select({ id: transactions.id })
              .from(transactions)
              .where(
                and(
                  eq(transactions.invoiceId, invoiceId as string),
                  eq(transactions.importKey, item.importKey),
                ),
              )
              .limit(1);
            if (existsKey) continue;
            const [plan] = await tx
              .select()
              .from(installmentPlans)
              .where(
                and(
                  eq(installmentPlans.id, rp.planId),
                  eq(installmentPlans.spaceId, spaceId),
                  eq(installmentPlans.cardId, target.card.id),
                  isNull(installmentPlans.deletedAt),
                ),
              );
            if (!plan) continue;
            const entries = await tx
              .select({
                tx: transactions,
                referenceMonth: invoices.referenceMonth,
              })
              .from(transactions)
              .innerJoin(invoices, eq(invoices.id, transactions.invoiceId))
              .where(
                and(eq(transactions.installmentPlanId, plan.id), isNull(transactions.deletedAt)),
              )
              .orderBy(asc(transactions.installmentNumber));
            if (!entries.length) continue;
            const replanned = replanCardInstallments(
              entries.map((e) => ({
                number: e.tx.installmentNumber ?? 1,
                amount: e.tx.amount,
                invoiceMonth: e.referenceMonth,
                anticipated: e.tx.anticipated,
              })),
              { number: rp.number, invoiceMonth: target.month },
              cardConfig(target.card),
              overrides,
            );
            let maxM = target.month;
            for (let idx = 0; idx < entries.length; idx++) {
              const cur = entries[idx];
              const rep = replanned[idx];
              if (!cur || !rep) continue;
              if (rep.toInvoiceMonth > maxM) maxM = rep.toInvoiceMonth;
              const targetInv = await ensureInvoice(tx, target.card, rep.toInvoiceMonth, userId);
              const settled = compareDates(rep.date, t) <= 0;
              await tx
                .update(transactions)
                .set({
                  invoiceId: targetInv.id,
                  date: rep.date,
                  status: settled ? 'settled' : 'planned',
                  settledAt: settled ? (cur.tx.settledAt ?? now) : null,
                  ...(cur.tx.installmentNumber === rp.number ? { importKey: item.importKey } : {}),
                })
                .where(eq(transactions.id, cur.tx.id));
            }
            await cardLedger(tx, target.card, t, { to: maxM });
            linked++;
          }
        }

        // Fatura de cartão: cria parcelamento k..N ancorado na fatura atual (12.4).
        if (planItems.length && target.kind === 'card') {
          const planThirdPartyCatId = planItems.some((i) => i.specialAction?.kind === 'third_party')
            ? await systemCategoryId(tx, spaceId, 'third_party')
            : null;
          const invRows = await tx
            .select()
            .from(invoices)
            .where(and(eq(invoices.cardId, target.card.id), isNull(invoices.deletedAt)));
          const byMonth = new Map(invRows.map((r) => [r.referenceMonth, r]));
          const overrides = (ym: string) => {
            const r = byMonth.get(ym);
            return r
              ? { closingDate: r.closingDateOverride, dueDate: r.dueDateOverride }
              : undefined;
          };
          for (const item of planItems) {
            const planCategoryId =
              item.specialAction?.kind === 'third_party'
                ? planThirdPartyCatId
                : (item.categoryId ?? null);
            const spec = item.installmentPlan as {
              description: string;
              current: number;
              total: number;
            };
            const [existsKey] = await tx
              .select({ id: transactions.id })
              .from(transactions)
              .where(
                and(
                  eq(transactions.invoiceId, invoiceId as string),
                  eq(transactions.importKey, item.importKey),
                ),
              )
              .limit(1);
            if (existsKey) continue;
            const generated = cardInstallments({
              card: cardConfig(target.card),
              installmentAmount: item.amount,
              installments: spec.total,
              startInstallment: spec.current,
              anchorInvoiceMonth: target.month,
              currentDate: t,
              overrides,
            });
            const firstDate = invoicePeriod(
              cardConfig(target.card),
              addYearMonths(target.month, -(spec.current - 1)),
              overrides,
            ).end;
            const [plan] = await tx
              .insert(installmentPlans)
              .values({
                spaceId,
                createdBy: userId,
                description: spec.description,
                totalAmount: item.amount * spec.total,
                installments: spec.total,
                firstDate,
                cardId: target.card.id,
                categoryId: planCategoryId,
                startInstallment: spec.current,
              })
              .returning();
            if (!plan) throw new Error('falha ao criar parcelamento na importação');
            let maxM = target.month;
            for (const g of generated) {
              const invMonth = g.invoiceMonth as string;
              if (invMonth > maxM) maxM = invMonth;
              const inv = await ensureInvoice(tx, target.card, invMonth, userId);
              const isCurrent = g.number === spec.current;
              const settled = isCurrent || compareDates(g.date, t) <= 0;
              await tx.insert(transactions).values({
                spaceId,
                createdBy: userId,
                type: 'expense',
                status: settled ? 'settled' : 'planned',
                amount: g.amount,
                date: g.date,
                description: `${spec.description} (${g.number}/${spec.total})`,
                cardId: target.card.id,
                invoiceId: inv.id,
                categoryId: planCategoryId,
                paymentMethod: 'credit',
                installmentPlanId: plan.id,
                installmentNumber: g.number,
                importKey: isCurrent ? item.importKey : null,
                settledAt: settled ? now : null,
              });
            }
            await cardLedger(tx, target.card, t, { to: maxM });
            created++;
          }
        }

        if (invoicePayItems.length && target.kind === 'account') {
          for (const item of invoicePayItems) {
            const payTarget = item.invoicePaymentTarget as {
              cardId: string;
              referenceMonth: string;
            };
            const cardRow = await findCard(tx, spaceId, payTarget.cardId);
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
            if (existsKey) continue;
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
            created++;
          }
        }

        if (transferItems.length && target.kind === 'account') {
          if (body.extendCounterpartStart) {
            const existingTransferKeys = new Set(
              (
                await tx
                  .select({ key: transactions.importKey })
                  .from(transactions)
                  .where(
                    and(
                      eq(transactions.accountId, target.account.id),
                      inArray(
                        transactions.importKey,
                        transferItems.map((i) => i.importKey),
                      ),
                    ),
                  )
              ).flatMap((r) => (r.key ? [r.key] : [])),
            );
            const byCounterpart = new Map<string, typeof transferItems>();
            for (const item of transferItems) {
              if (existingTransferKeys.has(item.importKey)) continue;
              const destId = item.transferAccountId as string;
              const list = byCounterpart.get(destId) ?? [];
              list.push(item);
              byCounterpart.set(destId, list);
            }
            for (const [counterpartId, itemsForCounterpart] of byCounterpart) {
              const counterpart = await findAccount(tx, spaceId, counterpartId);
              const earlier = itemsForCounterpart.filter((i) => i.date < counterpart.initialDate);
              if (earlier.length === 0) continue;
              const earliestDate = earlier.map((i) => i.date).sort()[0] as string;
              const [existingTx] = await tx
                .select({ id: transactions.id })
                .from(transactions)
                .where(
                  and(eq(transactions.accountId, counterpart.id), isNull(transactions.deletedAt)),
                )
                .limit(1);
              const effect = earlier.reduce(
                (s, i) => s + (i.type === 'expense' ? i.amount : -i.amount),
                0,
              );
              const nextInitialBalance =
                counterpart.initialBalance === 0 && !existingTx
                  ? 0
                  : counterpart.initialBalance - effect;
              await tx
                .update(accounts)
                .set({ initialDate: earliestDate, initialBalance: nextInitialBalance })
                .where(eq(accounts.id, counterpart.id));
            }
          }
          const transferCatId = await systemCategoryId(tx, spaceId, 'transfer');
          for (const item of transferItems) {
            const counterpartId = item.transferAccountId as string;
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
            if (existsKey) continue;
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
            created++;
          }
        }

        if (loanItems.length && target.kind === 'account') {
          const loanCatId = await systemCategoryId(tx, spaceId, 'loan');
          for (const item of loanItems) {
            const isGiven = item.specialAction?.kind === 'loan_given';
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
            if (existsKey) continue;
            if (item.specialAction?.contactId) {
              await assertContact(tx, spaceId, item.specialAction.contactId);
            }
            const dueDate = addDays(item.date, 30);
            await insertDebt(
              tx,
              spaceId,
              userId,
              {
                name: item.description.slice(0, 80),
                direction: isGiven ? 'owed_to_me' : 'i_owe',
                kind: 'personal_loan',
                principal: item.amount,
                contactId: item.specialAction?.contactId ?? null,
                paymentAccountId: target.account.id,
                paidInstallments: 0,
                phases: [
                  {
                    name: 'Empréstimo',
                    system: 'fixed',
                    total: item.amount,
                    index: 'none',
                    installments: 1,
                    firstDueDate: dueDate,
                    endsAtCompletion: false,
                    startsAfterCompletion: false,
                  },
                ],
              },
              [
                {
                  number: 1,
                  phase: 0,
                  phaseNumber: 1,
                  dueDate,
                  amount: item.amount,
                  principalPart: item.amount,
                  interestPart: 0,
                  balanceAfter: 0,
                  estimated: false,
                },
              ],
            );
            await tx.insert(transactions).values({
              spaceId,
              type: isGiven ? 'expense' : 'income',
              status: 'settled',
              amount: item.amount,
              date: item.date,
              description: item.description,
              categoryId: loanCatId,
              accountId: target.account.id,
              contactId: item.specialAction?.contactId ?? null,
              importKey: item.importKey,
              settledAt: now,
              createdBy: userId,
            });
            created++;
          }
        }

        const reimbursementCatId = regularItems.some(
          (i) => i.specialAction?.kind === 'reimbursement',
        )
          ? await systemCategoryId(tx, spaceId, 'reimbursement')
          : null;
        const thirdPartyCatId = regularItems.some((i) => i.specialAction?.kind === 'third_party')
          ? await systemCategoryId(tx, spaceId, 'third_party')
          : null;

        const firstPassRegular = regularItems.filter((i) => !i.specialAction?.reimbursesImportKey);
        const deferredReimbursements = regularItems.filter((i) =>
          Boolean(i.specialAction?.reimbursesImportKey),
        );

        const insertRegularChunk = async (
          chunk: typeof regularItems,
          resolveReimbursesId: (item: (typeof regularItems)[number]) => string | null,
        ) => {
          const inserted = await tx
            .insert(transactions)
            .values(
              chunk.map((i) => {
                const specialKind = i.specialAction?.kind;
                const resolvedCategoryId =
                  specialKind === 'reimbursement'
                    ? reimbursementCatId
                    : specialKind === 'third_party'
                      ? thirdPartyCatId
                      : (i.categoryId ?? null);
                return {
                  spaceId,
                  type: i.type,
                  status: 'settled' as const,
                  amount: i.amount,
                  date: i.date,
                  description: i.description,
                  categoryId: resolvedCategoryId,
                  reimbursesTransactionId:
                    specialKind === 'reimbursement' ? resolveReimbursesId(i) : null,
                  linkedTransactionId:
                    specialKind === 'third_party'
                      ? (i.specialAction?.linkedTransactionId ?? null)
                      : null,
                  ...(target.kind === 'account'
                    ? { accountId: target.account.id }
                    : { cardId: target.card.id, invoiceId, paymentMethod: 'credit' as const }),
                  importKey: i.importKey,
                  settledAt: now,
                  createdBy: userId,
                };
              }),
            )
            .onConflictDoNothing()
            .returning({ id: transactions.id, importKey: transactions.importKey });
          for (const row of inserted) {
            if (row.importKey) txIdByImportKey.set(row.importKey, row.id);
          }
          created += inserted.length;
        };

        for (let start = 0; start < firstPassRegular.length; start += 200) {
          const chunk = firstPassRegular.slice(start, start + 200);
          await insertRegularChunk(chunk, (i) => i.specialAction?.reimbursesTransactionId ?? null);
        }

        if (deferredReimbursements.length > 0) {
          const missingKeys = [
            ...new Set(
              deferredReimbursements
                .map((i) => i.specialAction?.reimbursesImportKey)
                .filter((k): k is string => Boolean(k && !txIdByImportKey.has(k))),
            ),
          ];
          if (missingKeys.length > 0) {
            const existingExpenses = await tx
              .select({ id: transactions.id, importKey: transactions.importKey })
              .from(transactions)
              .where(
                and(
                  eq(transactions.spaceId, spaceId),
                  target.kind === 'account'
                    ? eq(transactions.accountId, target.account.id)
                    : eq(transactions.invoiceId, invoiceId as string),
                  inArray(transactions.importKey, missingKeys),
                  isNull(transactions.deletedAt),
                ),
              );
            for (const row of existingExpenses) {
              if (row.importKey) txIdByImportKey.set(row.importKey, row.id);
            }
          }
          for (let start = 0; start < deferredReimbursements.length; start += 200) {
            const chunk = deferredReimbursements.slice(start, start + 200);
            await insertRegularChunk(chunk, (i) => {
              const key = i.specialAction?.reimbursesImportKey;
              return (
                (key ? txIdByImportKey.get(key) : null) ??
                i.specialAction?.reimbursesTransactionId ??
                null
              );
            });
          }
        }

        let rulesCreated = 0;
        for (const item of body.items) {
          if (
            !item.saveRule ||
            !item.categoryId ||
            item.categoryId === invoicePayCatId ||
            item.transferAccountId ||
            item.specialAction
          )
            continue;
          const pattern = suggestRulePattern(item.description);
          if (pattern.length < 2 || isGenericRulePattern(pattern)) continue;
          const [existingRule] = await tx
            .select({
              id: categoryRules.id,
              deletedAt: categoryRules.deletedAt,
              catDeletedAt: categories.deletedAt,
              catArchivedAt: categories.archivedAt,
            })
            .from(categoryRules)
            .leftJoin(categories, eq(categories.id, categoryRules.categoryId))
            .where(and(eq(categoryRules.spaceId, spaceId), eq(categoryRules.pattern, pattern)))
            .limit(1);
          let saved = false;
          if (!existingRule) {
            const inserted = await tx
              .insert(categoryRules)
              .values({ spaceId, pattern, categoryId: item.categoryId, createdBy: userId })
              .onConflictDoNothing()
              .returning({ id: categoryRules.id });
            saved = inserted.length > 0;
          } else if (
            existingRule.deletedAt !== null ||
            existingRule.catDeletedAt !== null ||
            existingRule.catArchivedAt !== null
          ) {
            await tx
              .update(categoryRules)
              .set({
                categoryId: item.categoryId,
                deletedAt: null,
                updatedAt: now,
              })
              .where(eq(categoryRules.id, existingRule.id));
            saved = true;
          }
          if (saved) {
            rulesCreated++;
          }
        }
        for (const item of body.items) {
          if (!item.specialAction) continue;
          const label =
            item.specialAction.kind === 'reimbursement'
              ? 'reembolso'
              : item.specialAction.kind === 'third_party'
                ? 'valor de terceiro em trânsito'
                : item.specialAction.kind === 'loan_given'
                  ? 'empréstimo concedido'
                  : 'empréstimo recebido';
          const pat = suggestRulePattern(item.description);
          if (pat.length >= 3) {
            learnedMemories.push({
              content: `Movimentações com "${pat}" costumam ser ${label}.`,
              kind: 'habit',
            });
          }
        }

        return { created, confirmed, linked, rulesCreated, newInitialDate };
      },
    );

    if (learnedMemories.length > 0) {
      void (async () => {
        for (const mem of learnedMemories) {
          await recordLearnedMemory(db, spaceId, userId, mem.content, mem.kind).catch(() => {});
        }
      })();
    }
    let balanceCheck: BalanceCheck | null = null;
    if (target.kind === 'account' && body.statementBalance) {
      const freshAccount = await findAccount(db, spaceId, target.account.id);
      const check = await buildBalanceCheck(
        spaceId,
        freshAccount,
        body.statementBalance.amount,
        body.statementBalance.date,
        'ofx',
        { statementKeys: new Set(body.items.map((i) => i.importKey)) },
      );
      if (check.gap === 0) {
        await db
          .update(accounts)
          .set({
            lastReconciledAt: body.statementBalance.date,
            lastReconciledBalance: body.statementBalance.amount,
          })
          .where(eq(accounts.id, freshAccount.id));
        balanceCheck = { ...check, reconciled: true };
      } else {
        balanceCheck = { ...check, reconciled: false };
      }
    }

    return {
      created,
      confirmed,
      linked,
      skipped: body.items.length - created - confirmed - linked,
      rulesCreated,
      newInitialDate,
      ...(balanceCheck ? { balanceCheck } : {}),
    };
  });

  /** Compara saldo informado pelo usuário (CSV ou conferência manual) com o do app (12.5). */
  app.post('/import/balance-check', async (request): Promise<BalanceCheck> => {
    const spaceId = spaceIdOf(request);
    const body = balanceCheckBodySchema.parse(request.body ?? {});
    const account = await findAccount(db, spaceId, body.accountId);
    const refDate = body.date ?? today();
    const check = await buildBalanceCheck(spaceId, account, body.bankBalance, refDate, 'manual');
    const reconciled = check.gap === 0 && body.markReconciled;
    if (reconciled) {
      await db
        .update(accounts)
        .set({ lastReconciledAt: refDate, lastReconciledBalance: body.bankBalance })
        .where(eq(accounts.id, account.id));
    }
    return { ...check, reconciled };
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
    if (isGenericRulePattern(pattern)) {
      throw badRequest(
        'generic_rule_pattern',
        'Esse trecho é genérico demais (use o nome do estabelecimento ou pessoa, não "Pix enviado" ou "Compra no débito").',
      );
    }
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
