import { OTHER_CATEGORY_ID } from '@finapp/core';
import type { ProjectionMonthItem, Transaction } from '@finapp/shared';

type TransactionLinkLike = Pick<
  Transaction,
  | 'id'
  | 'cardId'
  | 'invoiceId'
  | 'invoiceMonth'
  | 'invoiceCardId'
  | 'invoicePaymentId'
  | 'installmentPlanId'
  | 'debtInstallmentId'
  | 'debtId'
  | 'transferId'
>;

export interface TransactionHrefOptions {
  /**
   * `invoice`: quando já estamos dentro da fatura do cartão, compras avulsas vão para a
   * edição (`/lancamentos/:id`) em vez de apontar de volta para a própria fatura.
   */
  context?: 'default' | 'invoice';
}

/**
 * Destino natural ao tocar num lançamento (11.8):
 * - parcela de dívida → tela da dívida
 * - parcela de parcelamento/carnê → tela do parcelamento
 * - pagamento de fatura ou item de fatura (fora da fatura) → tela do cartão naquele mês
 * - transferência ou lançamento comum → tela de edição do lançamento
 */
export function transactionHref(
  t: TransactionLinkLike,
  options: TransactionHrefOptions = {},
): string {
  if (t.debtInstallmentId && t.debtId) return `/dividas/${t.debtId}`;
  if (t.installmentPlanId) return `/parcelamentos/${t.installmentPlanId}`;
  if (options.context !== 'invoice' && (t.invoicePaymentId || t.invoiceId)) {
    const cardId = t.invoiceCardId ?? t.cardId;
    if (cardId) {
      return t.invoiceMonth
        ? `/cartoes?cartao=${cardId}&mes=${t.invoiceMonth}`
        : `/cartoes?cartao=${cardId}`;
    }
  }
  return `/lancamentos/${t.id}`;
}

/** Destino natural ao tocar num item do detalhe do mês no Planejamento. */
export function projectionItemHref(item: ProjectionMonthItem): string {
  if (item.cardId && item.invoiceMonth) {
    return `/cartoes?cartao=${item.cardId}&mes=${item.invoiceMonth}`;
  }
  if (item.debtId) return `/dividas/${item.debtId}`;
  if (item.installmentPlanId) return `/parcelamentos/${item.installmentPlanId}`;
  if (item.transactionId) return `/lancamentos/${item.transactionId}`;
  return '/lancamentos';
}

/** Link de uma categoria nos Relatórios para Lançamentos já filtrado. */
export function categoryReportHref(
  categoryId: string,
  month: string,
  kind: 'income' | 'expense',
): string {
  const params = new URLSearchParams({ mes: month, tipo: kind });
  if (categoryId === 'none') {
    params.set('sem_categoria', '1');
  } else if (categoryId !== OTHER_CATEGORY_ID) {
    params.set('categoria', categoryId);
  }
  return `/lancamentos?${params.toString()}`;
}
