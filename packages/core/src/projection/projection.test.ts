import { describe, expect, it } from 'vitest';
import { classifyPlannedTransfer, projectCashFlow, type ProjectionEntry } from './index';

const entries: ProjectionEntry[] = [
  { date: '2026-10-07', amount: 300000, kind: 'income' },
  { date: '2026-10-15', amount: 200000, kind: 'income' },
  { date: '2026-10-10', amount: 150000, kind: 'invoice' },
  { date: '2026-10-05', amount: 120000, kind: 'fixed_expense' },
  { date: '2026-10-20', amount: 80000, kind: 'debt' },
  { date: '2026-10-25', amount: 10000, kind: 'other_expense' },
  { date: '2026-11-10', amount: 700000, kind: 'invoice' },
  { date: '2026-11-15', amount: 200000, kind: 'income' },
];

describe('projectCashFlow (RN 7)', () => {
  it('chains months and computes committed/free', () => {
    const [oct, nov, dec] = projectCashFlow({
      startingBalance: 100000,
      startMonth: '2026-10',
      months: 3,
      entries,
    });
    expect(oct).toEqual({
      month: '2026-10',
      openingBalance: 100000,
      income: 500000,
      fixedExpenses: 120000,
      invoices: 150000,
      debts: 80000,
      otherExpenses: 10000,
      committed: 350000,
      free: 150000,
      overdue: 0,
      closingBalance: 240000,
      negative: false,
    });
    expect(nov).toMatchObject({ openingBalance: 240000, closingBalance: -260000, negative: true });
    expect(dec).toMatchObject({ openingBalance: -260000, closingBalance: -260000, negative: true });
  });

  it('puts overdue planned expenses in the first month and drops overdue income', () => {
    const [oct, nov] = projectCashFlow({
      startingBalance: 0,
      startMonth: '2026-10',
      today: '2026-10-15',
      months: 2,
      entries: [
        { date: '2026-09-28', amount: 5000, kind: 'fixed_expense' },
        { date: '2026-09-28', amount: 9000, kind: 'income' },
        { date: '2026-10-10', amount: 4000, kind: 'invoice' }, // venceu (dia útil seguinte: 13/10)
        { date: '2026-10-20', amount: 3000, kind: 'other_expense' }, // ainda não venceu
        { date: '2026-11-01', amount: 9000, kind: 'income' },
      ],
    });
    expect(oct).toMatchObject({
      fixedExpenses: 5000,
      invoices: 4000,
      otherExpenses: 3000,
      income: 0,
      overdue: 9000,
      closingBalance: -12000,
    });
    expect(nov).toMatchObject({ overdue: 0, income: 9000 });
  });

  it('respects weekends and holidays when flagging overdue entries (RN 2)', () => {
    // 10/10/2026 é sábado e 12/10 é feriado: só vence de fato após 13/10.
    const [notYet] = projectCashFlow({
      startingBalance: 10000,
      startMonth: '2026-10',
      today: '2026-10-13',
      months: 1,
      entries: [{ date: '2026-10-10', amount: 2500, kind: 'fixed_expense' }],
    });
    expect(notYet?.overdue).toBe(0);

    const [past] = projectCashFlow({
      startingBalance: 10000,
      startMonth: '2026-10',
      today: '2026-10-14',
      months: 1,
      entries: [{ date: '2026-10-10', amount: 2500, kind: 'fixed_expense' }],
    });
    expect(past?.overdue).toBe(2500);
  });

  it('defaults to 12 months and validates input', () => {
    expect(
      projectCashFlow({ startingBalance: 0, startMonth: '2026-10', entries: [] }),
    ).toHaveLength(12);
    expect(
      projectCashFlow({ startingBalance: 0, startMonth: '2026-10', entries: [] }).at(-1)?.month,
    ).toBe('2027-09');
    expect(() =>
      projectCashFlow({ startingBalance: 0, startMonth: '2026-10', months: 37, entries: [] }),
    ).toThrow(RangeError);
    expect(() =>
      projectCashFlow({
        startingBalance: 0,
        startMonth: '2026-10',
        entries: [{ date: '2026-10-01', amount: -1, kind: 'income' }],
      }),
    ).toThrow(RangeError);
  });

  it('accepts a negative invoice total as a credit', () => {
    const [oct] = projectCashFlow({
      startingBalance: 10000,
      startMonth: '2026-10',
      months: 1,
      entries: [
        { date: '2026-10-10', amount: -2500, kind: 'invoice' },
        { date: '2026-10-15', amount: 1000, kind: 'debt' },
      ],
    });
    expect(oct).toMatchObject({ invoices: -2500, committed: -1500, closingBalance: 11500 });
  });
});

describe('classifyPlannedTransfer (RN 7)', () => {
  const included = new Set(['main', 'main2']);

  it('treats included -> excluded as other_expense and excluded -> included as income', () => {
    expect(
      classifyPlannedTransfer(
        [
          { accountId: 'main', type: 'transfer_out', date: '2026-10-20', amount: 48363 },
          { accountId: 'caixa', type: 'transfer_in', date: '2026-10-20', amount: 48363 },
        ],
        included,
      ),
    ).toEqual({ date: '2026-10-20', amount: 48363, kind: 'other_expense' });

    expect(
      classifyPlannedTransfer(
        [
          { accountId: 'caixa', type: 'transfer_out', date: '2026-10-22', amount: 10000 },
          { accountId: 'main', type: 'transfer_in', date: '2026-10-22', amount: 10000 },
        ],
        included,
      ),
    ).toEqual({ date: '2026-10-22', amount: 10000, kind: 'income' });
  });

  it('ignores transfers between two included, two excluded, or incomplete pairs', () => {
    expect(
      classifyPlannedTransfer(
        [
          { accountId: 'main', type: 'transfer_out', date: '2026-10-20', amount: 5000 },
          { accountId: 'main2', type: 'transfer_in', date: '2026-10-20', amount: 5000 },
        ],
        included,
      ),
    ).toBeNull();
    expect(
      classifyPlannedTransfer(
        [
          { accountId: 'caixa', type: 'transfer_out', date: '2026-10-20', amount: 5000 },
          { accountId: 'pagbank', type: 'transfer_in', date: '2026-10-20', amount: 5000 },
        ],
        included,
      ),
    ).toBeNull();
    expect(
      classifyPlannedTransfer(
        [{ accountId: 'main', type: 'transfer_out', date: '2026-10-20', amount: 5000 }],
        included,
      ),
    ).toBeNull();
  });
});
