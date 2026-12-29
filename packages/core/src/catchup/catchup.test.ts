import { describe, expect, it } from 'vitest';
import { catchUpStatus } from './index';

describe('catchUpStatus', () => {
  it('detects stale app, orders pass-through accounts before main, groups overdue by month', () => {
    const out = catchUpStatus({
      today: '2026-12-28',
      accounts: [
        {
          id: 'nu',
          name: 'Nubank',
          type: 'checking',
          balance: 100000,
          initialDate: '2026-01-01',
          lastReconciledAt: null,
          lastActivityDate: '2026-11-07',
          activityCount: 120,
          includeInTotals: true,
        },
        {
          id: 'caixa',
          name: 'Caixa',
          type: 'checking',
          balance: 0,
          initialDate: '2026-01-01',
          lastReconciledAt: null,
          lastActivityDate: '2026-11-05',
          activityCount: 10,
          includeInTotals: true,
        },
      ],
      unpaidInvoices: [
        {
          cardId: 'c1',
          cardName: 'Inter',
          referenceMonth: '2026-12',
          closingDate: '2026-12-05',
          dueDate: '2026-12-12',
          status: 'overdue',
          total: 50000,
          paid: 0,
          remaining: 50000,
          paymentAccountId: 'nu',
        },
      ],
      cardsWithoutPaymentAccount: [{ cardId: 'c2', cardName: 'Mercado Pago' }],
      overduePlanned: [
        {
          id: 't1',
          date: '2026-11-10',
          type: 'expense',
          amount: 48363,
          description: 'Juros de obra',
          accountId: 'caixa',
          accountName: 'Caixa',
          estimated: true,
          recurrenceId: null,
          debtInstallmentId: 'di1',
        },
        {
          id: 't2',
          date: '2026-12-10',
          type: 'expense',
          amount: 48363,
          description: 'Juros de obra',
          accountId: 'caixa',
          accountName: 'Caixa',
          estimated: true,
          recurrenceId: null,
          debtInstallmentId: 'di2',
        },
        {
          id: 't3',
          date: '2026-12-28',
          type: 'expense',
          amount: 10000,
          description: 'Vence hoje (não atrasado)',
          accountId: 'nu',
          accountName: 'Nubank',
          estimated: false,
          recurrenceId: null,
          debtInstallmentId: null,
        },
      ],
      variableEntries: [
        {
          id: 't1',
          date: '2026-11-10',
          type: 'expense',
          amount: 48363,
          description: 'Juros de obra',
          accountId: 'caixa',
          accountName: 'Caixa',
          estimated: true,
          recurrenceId: null,
          debtInstallmentId: 'di1',
        },
      ],
    });

    expect(out.appStaleDays).toBe(51);
    expect(out.maxAccountStaleDays).toBe(53);
    expect(out.accounts.map((a) => a.id)).toEqual(['caixa', 'nu']);
    expect(out.overdueCount).toBe(2);
    expect(out.overdueByMonth.map((m) => m.month)).toEqual(['2026-11', '2026-12']);
    expect(out.needsCatchUp).toBe(true);
    expect(out.estimatedMinutes).toBeGreaterThanOrEqual(3);
  });

  it('reports needsCatchUp = false when accounts are recent and no pending items exist', () => {
    const out = catchUpStatus({
      today: '2026-12-28',
      accounts: [
        {
          id: 'nu',
          name: 'Nubank',
          type: 'checking',
          balance: 100000,
          initialDate: '2026-01-01',
          lastReconciledAt: '2026-12-28',
          lastActivityDate: '2026-11-01',
          activityCount: 10,
          includeInTotals: true,
        },
      ],
      unpaidInvoices: [],
      cardsWithoutPaymentAccount: [],
      overduePlanned: [],
      variableEntries: [],
    });

    expect(out.appStaleDays).toBe(0);
    expect(out.needsCatchUp).toBe(false);
    expect(out.totalPending).toBe(0);
    expect(out.estimatedMinutes).toBe(0);
  });
});

