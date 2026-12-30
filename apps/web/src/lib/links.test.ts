import { describe, expect, it } from 'vitest';
import { categoryReportHref, projectionItemHref, transactionHref } from './links';

const base = {
  id: 'tx-1',
  cardId: null,
  invoiceId: null,
  invoiceMonth: null,
  invoiceCardId: null,
  invoicePaymentId: null,
  installmentPlanId: null,
  debtInstallmentId: null,
  debtId: null,
  transferId: null,
};

describe('transactionHref (11.8)', () => {
  it('routes debt installments to the debt screen', () => {
    expect(transactionHref({ ...base, debtInstallmentId: 'di-1', debtId: 'debt-1' })).toBe(
      '/dividas/debt-1',
    );
    // Mesmo dentro da fatura, parcela de dívida no cartão leva à dívida.
    expect(
      transactionHref(
        {
          ...base,
          cardId: 'card-1',
          invoiceId: 'inv-1',
          invoiceMonth: '2026-11',
          debtInstallmentId: 'di-1',
          debtId: 'debt-1',
        },
        { context: 'invoice' },
      ),
    ).toBe('/dividas/debt-1');
  });

  it('routes installments to the plan screen', () => {
    expect(
      transactionHref({
        ...base,
        cardId: 'card-1',
        invoiceId: 'inv-1',
        invoiceMonth: '2026-11',
        installmentPlanId: 'plan-1',
      }),
    ).toBe('/parcelamentos/plan-1');
  });

  it('routes card items and invoice payments to the card invoice outside the invoice view', () => {
    expect(
      transactionHref({
        ...base,
        cardId: 'card-1',
        invoiceId: 'inv-1',
        invoiceMonth: '2026-11',
      }),
    ).toBe('/cartoes?cartao=card-1&mes=2026-11');

    expect(
      transactionHref({
        ...base,
        invoicePaymentId: 'pay-1',
        invoiceCardId: 'card-2',
        invoiceMonth: '2026-10',
      }),
    ).toBe('/cartoes?cartao=card-2&mes=2026-10');

    // Dentro da fatura, compra avulsa abre edição.
    expect(
      transactionHref(
        {
          ...base,
          cardId: 'card-1',
          invoiceId: 'inv-1',
          invoiceMonth: '2026-11',
        },
        { context: 'invoice' },
      ),
    ).toBe('/lancamentos/tx-1');
  });

  it('routes transfers and regular entries to transaction edit', () => {
    expect(transactionHref({ ...base, transferId: 'tr-1' })).toBe('/lancamentos/tx-1');
    expect(transactionHref(base)).toBe('/lancamentos/tx-1');
  });
});

describe('projectionItemHref & categoryReportHref', () => {
  it('routes each projection month item to its screen', () => {
    const common = {
      id: 'x',
      date: '2026-10-20',
      description: 'X',
      amount: 1000,
      overdue: false,
      transactionId: null,
      debtId: null,
      installmentPlanId: null,
      cardId: null,
      invoiceMonth: null,
    };
    expect(
      projectionItemHref({
        ...common,
        kind: 'invoice',
        cardId: 'c1',
        invoiceMonth: '2026-10',
      }),
    ).toBe('/cartoes?cartao=c1&mes=2026-10');
    expect(projectionItemHref({ ...common, kind: 'debt', debtId: 'd1', transactionId: 't1' })).toBe(
      '/dividas/d1',
    );
    expect(
      projectionItemHref({
        ...common,
        kind: 'debt',
        installmentPlanId: 'p1',
        transactionId: 't1',
      }),
    ).toBe('/parcelamentos/p1');
    expect(projectionItemHref({ ...common, kind: 'fixed_expense', transactionId: 't1' })).toBe(
      '/lancamentos/t1',
    );
  });

  it('builds filtered transactions links for report categories', () => {
    expect(categoryReportHref('cat-1', '2026-10', 'expense')).toBe(
      '/lancamentos?mes=2026-10&tipo=expense&categoria=cat-1',
    );
    expect(categoryReportHref('other', '2026-10', 'expense')).toBe(
      '/lancamentos?mes=2026-10&tipo=expense',
    );
    expect(categoryReportHref('none', '2026-10', 'income')).toBe(
      '/lancamentos?mes=2026-10&tipo=income&sem_categoria=1',
    );
  });
});
