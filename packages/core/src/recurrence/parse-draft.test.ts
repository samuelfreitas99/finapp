import { describe, expect, it } from 'vitest';
import { parseRecurrenceDraft } from './parse-draft';

describe('parseRecurrenceDraft', () => {
  it('parses salary on nth business day', () => {
    const draft = parseRecurrenceDraft('Salário R$ 3.500,00 no 5º dia útil no Nubank');
    expect(draft.type).toBe('income');
    expect(draft.amount).toBe(350_000);
    expect(draft.frequency).toBe('monthly');
    expect(draft.dayRule).toEqual({ kind: 'nth_business_day', n: 5 });
    expect(draft.accountHint).toBe('Nubank');
    expect(draft.categoryHint).toBe('Salário');
    expect(draft.missing).toEqual([]);
  });

  it('parses variable utility bill', () => {
    const draft = parseRecurrenceDraft('Conta de luz aproximadamente 180 reais todo dia 15');
    expect(draft.type).toBe('expense');
    expect(draft.amount).toBe(18_000);
    expect(draft.variableAmount).toBe(true);
    expect(draft.dayRule).toEqual({ kind: 'fixed_day', day: 15 });
    expect(draft.categoryHint).toBe('Energia');
  });

  it('parses recurring transfer between accounts', () => {
    const draft = parseRecurrenceDraft('Transfiro 500 reais do Nubank para a Caixa todo dia 10');
    expect(draft.type).toBe('transfer');
    expect(draft.amount).toBe(50_000);
    expect(draft.accountHint?.toLowerCase()).toContain('nubank');
    expect(draft.toAccountHint?.toLowerCase()).toContain('caixa');
    expect(draft.dayRule).toEqual({ kind: 'fixed_day', day: 10 });
  });
});
