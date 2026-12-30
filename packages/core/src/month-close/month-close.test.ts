import { describe, expect, it } from 'vitest';
import { evaluateMonthClose } from './index';

describe('evaluateMonthClose (22.2 #5)', () => {
  it('marks month ready to close when all four steps are done', () => {
    const res = evaluateMonthClose({
      month: '2026-12',
      unpaidClosedInvoicesCount: 0,
      staleAccountsCount: 0,
      uncategorizedCount: 0,
      unlinkedReimbursementsCount: 0,
      openThirdPartyGroupsCount: 0,
      exceededBudgetsCount: 0,
    });
    expect(res.completedCount).toBe(4);
    expect(res.totalCount).toBe(4);
    expect(res.readyToClose).toBe(true);
    expect(res.steps.every((s) => s.status === 'done')).toBe(true);
  });

  it('flags pending steps and points to the right action route', () => {
    const res = evaluateMonthClose({
      month: '2026-11',
      unpaidClosedInvoicesCount: 1,
      staleAccountsCount: 2,
      uncategorizedCount: 0,
      unlinkedReimbursementsCount: 0,
      openThirdPartyGroupsCount: 3,
      exceededBudgetsCount: 1,
    });
    expect(res.completedCount).toBe(0);
    expect(res.readyToClose).toBe(false);
    expect(res.steps.find((s) => s.id === 'cleanup')?.actionHref).toBe('/terceiros');
    expect(res.steps.find((s) => s.id === 'invoices')?.actionHref).toBe('/cartoes');
    expect(res.steps.find((s) => s.id === 'accounts')?.actionHref).toBe('/em-dia?passo=6');
    expect(res.steps.find((s) => s.id === 'review')?.actionHref).toBe('/orcamentos');
  });
});
