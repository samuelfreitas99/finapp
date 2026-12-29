import { matchCategoryRule, normalizeText, parseQuickEntry } from '@finapp/core';
import {
  quickEntryParseBodySchema,
  quickEntryParseResponseSchema,
  type QuickEntryParseResponse,
} from '@finapp/shared';
import { and, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { accounts, categories, categoryRules, contacts, creditCards } from '../../db/schema';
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

/**
 * Lançamento por linguagem natural (15.6).
 * 1) Parser determinístico em `packages/core` + regras de categoria.
 * 2) IA local apenas como reserva quando faltam campos críticos e está ativada.
 * Nunca grava lançamentos no banco — retorna apenas a prévia para confirmação.
 */
export function quickEntryRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  app.post('/quick-entry/parse', async (request): Promise<QuickEntryParseResponse> => {
    const spaceId = spaceIdOf(request);
    const body = quickEntryParseBodySchema.parse(request.body ?? {});

    const [accRows, cardRows, catRows, contactRows, ruleRows] = await Promise.all([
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

    const t = today();
    let parsed = parseQuickEntry(body.text, {
      today: t,
      accounts: accRows,
      cards: cardRows,
      categories: catRows,
      contacts: contactRows,
    });

    if (!parsed.categoryId && (parsed.kind === 'expense' || parsed.kind === 'income')) {
      const ruleMatch = matchCategoryRule(body.text, ruleRows);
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
      (!parsed.amount ||
        ((parsed.kind === 'expense' || parsed.kind === 'income') && !parsed.categoryId));

    if (needsAi && ai) {
      const aiRes = await ai.parseQuickEntry(body.text, {
        today: t,
        accounts: accRows.map((a) => a.name),
        cards: cardRows.map((c) => c.name),
        categories: catRows.map((c) => c.name),
        contacts: contactRows.map((c) => c.name),
      });
      if (aiRes) {
        source = 'ai';
        const accId = parsed.accountId ?? findByNameHint(accRows, aiRes.accountHint);
        const toAccId = parsed.toAccountId ?? findByNameHint(accRows, aiRes.toAccountHint);
        const cId = parsed.cardId ?? findByNameHint(cardRows, aiRes.cardHint);
        const catId = parsed.categoryId ?? findByNameHint(catRows, aiRes.categoryHint);
        const ctId = parsed.contactId ?? findByNameHint(contactRows, aiRes.contactHint);
        const nextKind = parsed.amount ? parsed.kind : aiRes.kind;
        const nextAmount = parsed.amount ?? aiRes.amountCents ?? null;
        const nextMissing: string[] = [];
        if (!nextAmount) nextMissing.push('amount');
        if (nextKind === 'transfer' && (!accId || !toAccId)) nextMissing.push('accounts');
        if ((nextKind === 'expense' || nextKind === 'income') && !catId) {
          nextMissing.push('category');
        }
        parsed = {
          kind: nextKind,
          amount: nextAmount,
          description: aiRes.description?.trim() || parsed.description,
          date: aiRes.date ?? parsed.date,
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
  });
}
