import type { ISODate } from '@finapp/core';
import { and, eq, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Db } from '../db/client';
import { transactions } from '../db/schema';
import { recordInstallmentPayment } from '../modules/debts/service';

/**
 * Item de fatura (compra, parcela, assinatura) é efetivado na data: o atraso de cartão é só
 * da fatura, nunca do item. Parcela de dívida no cartão também vira paga na dívida.
 * Roda todo dia e na subida (idempotente).
 * @see RN 4, RN 6.6, ADR-020
 */
export async function settleDueCardItems(db: Db, today: ISODate): Promise<number> {
  const due = await db
    .select()
    .from(transactions)
    .where(
      and(
        isNotNull(transactions.invoiceId),
        eq(transactions.status, 'planned'),
        isNull(transactions.deletedAt),
        lte(transactions.date, today),
      ),
    );
  for (const t of due) {
    await db.transaction(async (tx) => {
      await tx
        .update(transactions)
        .set({ status: 'settled', settledAt: new Date(), estimated: false })
        .where(eq(transactions.id, t.id));
      if (t.debtInstallmentId) {
        await recordInstallmentPayment(tx, {
          installmentId: t.debtInstallmentId,
          amount: t.amount,
          date: t.date,
          transactionId: t.id,
          today,
          userId: null,
        });
      }
    });
  }
  return due.length;
}
