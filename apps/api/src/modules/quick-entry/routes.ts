import { matchCategoryRule, normalizeText, parseQuickEntry, type ISODate } from '@finapp/core';
import {
  quickEntryImageBodySchema,
  quickEntryParseBodySchema,
  quickEntryParseResponseSchema,
  type QuickEntryParseResponse,
} from '@finapp/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AiProvider } from '../../ai';
import type { Db } from '../../db/client';
import { accounts, categories, categoryRules, contacts, creditCards } from '../../db/schema';
import { badRequest } from '../../http/errors';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';

function findByNameHint<T extends { id: string; name: string }>(
  items: readonly T[],
  hint: string | null | undefined,
): string | null {
  if (!hint?.trim()) return null;
  const h = normalizeText(hint);
  const found = items.find((i) => {
    const n = normalizeText(i.name);
    return n === h || n.includes(h) || h.includes(n);
  });
  return found?.id ?? null;
}

async function loadSpaceContext(db: Db, spaceId: string) {
  const [accRows, cardRows, catRows, contactRows, ruleRows] = await Promise.all([
    db
      .select({ id: accounts.id, name: accounts.name })
      .from(accounts)
      .where(
        and(eq(accounts.spaceId, spaceId), isNull(accounts.deletedAt), isNull(accounts.archivedAt)),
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
    db
      .select({ id: categories.id, name: categories.name, kind: categories.kind })
      .from(categories)
      .where(
        and(
          eq(categories.spaceId, spaceId),
          eq(categories.isSystem, false),
          isNull(categories.deletedAt),
          isNull(categories.archivedAt),
        ),
      ),
    db
      .select({ id: contacts.id, name: contacts.name })
      .from(contacts)
      .where(and(eq(contacts.spaceId, spaceId), isNull(contacts.deletedAt))),
    db
      .select({
        id: categoryRules.id,
        pattern: categoryRules.pattern,
        categoryId: categoryRules.categoryId,
      })
      .from(categoryRules)
      .where(and(eq(categoryRules.spaceId, spaceId), isNull(categoryRules.deletedAt))),
  ]);
  return { accRows, cardRows, catRows, contactRows, ruleRows };
}

/**
 * Interpreta um texto de lançamento financeiro para o espaço autenticado:
 * determinístico primeiro + IA apenas como reserva. Nunca grava no banco.
 */
export async function parseQuickEntryForSpace(
  db: Db,
  spaceId: string,
  text: string,
  t: ISODate,
  ai?: AiProvider,
  opts?: { skipAiIfAmountKnown?: boolean },
): Promise<QuickEntryParseResponse> {
  const { accRows, cardRows, catRows, contactRows, ruleRows } = await loadSpaceContext(db, spaceId);

  let parsed = parseQuickEntry(text, {
    today: t,
    accounts: accRows,
    cards: cardRows,
    categories: catRows,
    contacts: contactRows,
  });

  if (!parsed.categoryId && (parsed.kind === 'expense' || parsed.kind === 'income')) {
    const ruleMatch = matchCategoryRule(text, ruleRows);
    if (ruleMatch) {
      const matchedCat = catRows.find((c) => c.id === ruleMatch.categoryId);
      if (matchedCat && matchedCat.kind === parsed.kind) {
        parsed = {
          ...parsed,
          categoryId: matchedCat.id,
          missingFields: parsed.missingFields.filter((f) => f !== 'category'),
        };
      }
    }
  }

  let source: 'deterministic' | 'ai' = 'deterministic';
  const needsAi =
    ai?.isEnabled() &&
    !(opts?.skipAiIfAmountKnown && parsed.amount) &&
    (!parsed.amount ||
      ((parsed.kind === 'expense' || parsed.kind === 'income') && !parsed.categoryId));

  if (needsAi && ai) {
    const aiRes = await ai.parseQuickEntry(text, {
      today: t,
      accounts: accRows.map((a) => a.name),
      cards: cardRows.map((c) => c.name),
      categories: catRows.map((c) => c.name),
      contacts: contactRows.map((c) => c.name),
    });
    if (aiRes) {
      source = 'ai';
      const nextKind = parsed.amount ? parsed.kind : aiRes.kind;
      const accId = parsed.accountId ?? findByNameHint(accRows, aiRes.accountHint);
      const toAccId = parsed.toAccountId ?? findByNameHint(accRows, aiRes.toAccountHint);
      const cId = parsed.cardId ?? findByNameHint(cardRows, aiRes.cardHint);
      const catId =
        parsed.categoryId ??
        (nextKind === 'expense' || nextKind === 'income'
          ? findByNameHint(
              catRows.filter((c) => c.kind === nextKind),
              aiRes.categoryHint,
            )
          : null);
      const ctId = parsed.contactId ?? findByNameHint(contactRows, aiRes.contactHint);
      const nextAmount = parsed.amount ?? aiRes.amountCents ?? null;
      const nextMissing: string[] = [];
      if (!nextAmount) nextMissing.push('amount');
      if (nextKind === 'transfer' && (!accId || !toAccId)) nextMissing.push('accounts');
      if ((nextKind === 'expense' || nextKind === 'income') && !catId) {
        nextMissing.push('category');
      }
      const hasExplicitDate =
        /\b(hoje|ontem|anteontem|amanha|depois de amanha|\d{1,2}\/\d{1,2}|dia\s+\d{1,2})\b/.test(
          normalizeText(text),
        );
      parsed = {
        kind: nextKind,
        amount: nextAmount,
        description: aiRes.description?.trim() || parsed.description,
        date: hasExplicitDate ? parsed.date : (aiRes.date ?? parsed.date),
        accountId: accId,
        toAccountId: toAccId,
        cardId: cId,
        categoryId: catId,
        contactId: ctId,
        installments: parsed.installments ?? aiRes.installments ?? null,
        missingFields: nextMissing,
        confidence: Math.max(parsed.confidence, aiRes.confidence),
      };
    }
  }

  return quickEntryParseResponseSchema.parse({ source, parsed });
}

/**
 * Lançamento por linguagem natural (15.6) e leitura de comprovantes por imagem (18.3).
 * 1) Parser determinístico em `packages/core` + regras de categoria (texto).
 * 2) IA local apenas como reserva (texto) ou OCR/visão local (imagem).
 * Nunca grava lançamentos no banco — retorna apenas a prévia para confirmação.
 */
export function quickEntryRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  app.post('/quick-entry/parse', async (request): Promise<QuickEntryParseResponse> => {
    const spaceId = spaceIdOf(request);
    const body = quickEntryParseBodySchema.parse(request.body ?? {});
    return parseQuickEntryForSpace(db, spaceId, body.text, today(), ai);
  });

  app.post(
    '/quick-entry/parse-image',
    { bodyLimit: 3 * 1024 * 1024 },
    async (request): Promise<QuickEntryParseResponse> => {
      if (!ai?.isEnabled()) {
        throw badRequest(
          'ai_disabled',
          'A leitura de comprovantes por imagem precisa do assistente ativado.',
        );
      }
      const spaceId = spaceIdOf(request);
      const body = quickEntryImageBodySchema.parse(request.body ?? {});
      const { accRows, cardRows, catRows, contactRows, ruleRows } = await loadSpaceContext(
        db,
        spaceId,
      );

      const t = today();
      const aiRes = await ai.parseReceiptImage(body.imageBase64, {
        today: t,
        accounts: accRows.map((a) => a.name),
        cards: cardRows.map((c) => c.name),
        categories: catRows.map((c) => c.name),
        contacts: contactRows.map((c) => c.name),
      });
      if (!aiRes) {
        throw badRequest(
          'receipt_unreadable',
          'Não foi possível ler os dados da imagem. Tente outra foto mais nítida.',
        );
      }

      const description = aiRes.description?.trim() || '';
      const accId = findByNameHint(accRows, aiRes.accountHint);
      const toAccId = findByNameHint(accRows, aiRes.toAccountHint);
      const cId = findByNameHint(cardRows, aiRes.cardHint);
      let catId = findByNameHint(catRows, aiRes.categoryHint);
      const ctId = findByNameHint(contactRows, aiRes.contactHint);

      if (!catId && description && (aiRes.kind === 'expense' || aiRes.kind === 'income')) {
        const ruleMatch = matchCategoryRule(description, ruleRows);
        if (ruleMatch) {
          const matchedCat = catRows.find((c) => c.id === ruleMatch.categoryId);
          if (matchedCat && matchedCat.kind === aiRes.kind) catId = matchedCat.id;
        }
      }

      const amount = aiRes.amountCents ?? null;
      const missingFields: string[] = [];
      if (!amount) missingFields.push('amount');
      if (aiRes.kind === 'transfer' && (!accId || !toAccId)) missingFields.push('accounts');
      if ((aiRes.kind === 'expense' || aiRes.kind === 'income') && !catId) {
        missingFields.push('category');
      }

      return quickEntryParseResponseSchema.parse({
        source: 'ai',
        parsed: {
          kind: aiRes.kind,
          amount,
          description,
          date: aiRes.date ?? t,
          accountId: accId,
          toAccountId: toAccId,
          cardId: cId,
          categoryId: catId,
          contactId: ctId,
          installments: aiRes.installments ?? null,
          missingFields,
          confidence: aiRes.confidence,
        },
      });
    },
  );
}
