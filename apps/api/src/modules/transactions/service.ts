import { isoDateSchema, type Transaction } from '@finapp/shared';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../../db/client';
import {
  categories,
  contacts,
  debtInstallments,
  invoicePayments,
  invoices,
  tags,
  transactions,
  transactionTags,
} from '../../db/schema';
import type { DbExecutor } from '../../db/seed';
import { badRequest, notFound } from '../../http/errors';

export type TransactionRow = typeof transactions.$inferSelect;

export interface TransactionExtra {
  debtId?: string | null;
  invoiceMonth?: string | null;
  invoiceCardId?: string | null;
  specialKind?: 'reimbursement' | 'third_party' | null;
}

export function toTransaction(
  row: TransactionRow,
  tagIds: string[] = [],
  extra: TransactionExtra = {},
): Transaction {
  return {
    id: row.id,
    type: row.type,
    status: row.status,
    amount: row.amount,
    date: row.date,
    description: row.description,
    notes: row.notes,
    accountId: row.accountId,
    cardId: row.cardId,
    invoiceId: row.invoiceId,
    invoiceMonth: extra.invoiceMonth ?? null,
    invoiceCardId: extra.invoiceCardId ?? null,
    invoicePaymentId: row.invoicePaymentId,
    specialKind: extra.specialKind ?? null,
    reimbursesTransactionId: row.reimbursesTransactionId,
    linkedTransactionId: row.linkedTransactionId,
    installmentPlanId: row.installmentPlanId,
    installmentNumber: row.installmentNumber,
    debtInstallmentId: row.debtInstallmentId,
    debtId: extra.debtId ?? null,
    anticipated: row.anticipated,
    recurrenceId: row.recurrenceId,
    estimated: row.estimated,
    categoryId: row.categoryId,
    paymentMethod: row.paymentMethod,
    pixCounterparty: row.pixCounterparty,
    contactId: row.contactId,
    transferId: row.transferId,
    tagIds,
    settledAt: row.settledAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Converte linhas de `transactions` em DTO completo com tags, `debtId` (quando parcela de
 * dívida) e `invoiceMonth`/`invoiceCardId` (quando item de fatura ou pagamento de fatura).
 */
export async function enrichTransactions(
  db: Db,
  rows: readonly TransactionRow[],
): Promise<Transaction[]> {
  if (!rows.length) return [];
  const debtInstIds = [
    ...new Set(rows.map((r) => r.debtInstallmentId).filter((id): id is string => Boolean(id))),
  ];
  const payIds = [
    ...new Set(rows.map((r) => r.invoicePaymentId).filter((id): id is string => Boolean(id))),
  ];
  const catIds = [
    ...new Set(rows.map((r) => r.categoryId).filter((id): id is string => Boolean(id))),
  ];
  const [tagMap, debtInstRows, paymentRows, catRows] = await Promise.all([
    tagsOf(
      db,
      rows.map((r) => r.id),
    ),
    debtInstIds.length
      ? db
          .select({ id: debtInstallments.id, debtId: debtInstallments.debtId })
          .from(debtInstallments)
          .where(inArray(debtInstallments.id, debtInstIds))
      : [],
    payIds.length
      ? db
          .select({ id: invoicePayments.id, invoiceId: invoicePayments.invoiceId })
          .from(invoicePayments)
          .where(inArray(invoicePayments.id, payIds))
      : [],
    catIds.length
      ? db
          .select({ id: categories.id, systemKey: categories.systemKey })
          .from(categories)
          .where(inArray(categories.id, catIds))
      : [],
  ]);
  const debtByInst = new Map(debtInstRows.map((d) => [d.id, d.debtId]));
  const invIdByPayment = new Map(paymentRows.map((p) => [p.id, p.invoiceId]));
  const specialByCat = new Map<string, 'reimbursement' | 'third_party' | null>(
    catRows.map((c) => [
      c.id,
      c.systemKey === 'reimbursement' || c.systemKey === 'third_party' ? c.systemKey : null,
    ]),
  );
  const allInvIds = [
    ...new Set([
      ...rows.map((r) => r.invoiceId).filter((id): id is string => Boolean(id)),
      ...paymentRows.map((p) => p.invoiceId),
    ]),
  ];
  const invRows = allInvIds.length
    ? await db
        .select({
          id: invoices.id,
          referenceMonth: invoices.referenceMonth,
          cardId: invoices.cardId,
        })
        .from(invoices)
        .where(inArray(invoices.id, allInvIds))
    : [];
  const invById = new Map(invRows.map((i) => [i.id, i]));

  return rows.map((r) => {
    const invId =
      r.invoiceId ?? (r.invoicePaymentId ? invIdByPayment.get(r.invoicePaymentId) : null);
    const inv = invId ? invById.get(invId) : undefined;
    return toTransaction(r, tagMap.get(r.id) ?? [], {
      debtId: r.debtInstallmentId ? (debtByInst.get(r.debtInstallmentId) ?? null) : null,
      invoiceMonth: inv?.referenceMonth ?? null,
      invoiceCardId: inv?.cardId ?? null,
      specialKind: r.categoryId ? (specialByCat.get(r.categoryId) ?? null) : null,
    });
  });
}

/** Lançamento do espaço (não apagado), ou 404. */
export async function findTransaction(db: DbExecutor, spaceId: string, id: string) {
  const [row] = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.id, id),
        eq(transactions.spaceId, spaceId),
        isNull(transactions.deletedAt),
      ),
    );
  if (!row) throw notFound('Lançamento');
  return row;
}

/** As duas pontas de uma transferência (saída primeiro). */
export async function transferLegs(db: DbExecutor, spaceId: string, transferId: string) {
  const legs = await db
    .select()
    .from(transactions)
    .where(
      and(
        eq(transactions.transferId, transferId),
        eq(transactions.spaceId, spaceId),
        isNull(transactions.deletedAt),
      ),
    );
  const rank = (r: TransactionRow) => (r.type === 'transfer_out' ? 0 : 1);
  return legs.sort((a, b) => rank(a) - rank(b));
}

export async function assertContact(db: DbExecutor, spaceId: string, id: string) {
  const [row] = await db
    .select({ id: contacts.id })
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.spaceId, spaceId), isNull(contacts.deletedAt)));
  if (!row) throw badRequest('invalid_contact', 'Contato não encontrado neste espaço.');
}

/** Substitui as tags do lançamento, conferindo que todas são do espaço. */
export async function setTags(
  db: DbExecutor,
  spaceId: string,
  transactionId: string,
  tagIds: readonly string[],
) {
  const unique = [...new Set(tagIds)];
  if (unique.length) {
    const found = await db
      .select({ id: tags.id })
      .from(tags)
      .where(and(inArray(tags.id, unique), eq(tags.spaceId, spaceId), isNull(tags.deletedAt)));
    if (found.length !== unique.length) {
      throw badRequest('invalid_tag', 'Alguma tag não existe neste espaço.');
    }
  }
  await db.delete(transactionTags).where(eq(transactionTags.transactionId, transactionId));
  if (unique.length) {
    await db.insert(transactionTags).values(unique.map((tagId) => ({ transactionId, tagId })));
  }
}

/** Tags de cada lançamento. */
export async function tagsOf(db: Db, ids: readonly string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (!ids.length) return map;
  const rows = await db
    .select()
    .from(transactionTags)
    .where(inArray(transactionTags.transactionId, [...ids]));
  for (const r of rows) map.set(r.transactionId, [...(map.get(r.transactionId) ?? []), r.tagId]);
  return map;
}

/** Cursor opaco `(date, id)` da listagem (ordem: data desc, id desc). */
export function encodeCursor(row: { date: string; id: string }): string {
  return Buffer.from(JSON.stringify([row.date, row.id])).toString('base64url');
}

export function decodeCursor(cursor: string): { date: string; id: string } {
  try {
    const [date, id] = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown[];
    if (isoDateSchema.safeParse(date).success && z.uuid().safeParse(id).success) {
      return { date: date as string, id: id as string };
    }
  } catch {
    // cai no erro abaixo
  }
  throw badRequest('invalid_cursor', 'Cursor inválido.');
}
