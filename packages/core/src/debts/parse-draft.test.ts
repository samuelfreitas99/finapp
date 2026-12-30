import { describe, expect, it } from 'vitest';
import { parseDebtDraft } from './parse-draft';

describe('parseDebtDraft', () => {
  const today = '2026-12-30';

  it('parses SAC financing with annual rate and bank', () => {
    const draft = parseDebtDraft(
      'Financiamento carro 60 mil no Itaú pela SAC em 48x juros de 12% ao ano dia 15',
      today,
    );
    expect(draft.direction).toBe('i_owe');
    expect(draft.kind).toBe('financing');
    expect(draft.institution).toBe('Itaú');
    expect(draft.system).toBe('sac');
    expect(draft.principal).toBe(6_000_000);
    expect(draft.installments).toBe(48);
    expect(draft.ratePercent).toBe(12);
    expect(draft.rateBase).toBe('annual');
    expect(draft.dueDay).toBe(15);
    expect(draft.firstDueDate).toBe('2027-01-15');
    expect(draft.missing).toEqual([]);
  });

  it('parses personal loan owed to me', () => {
    const draft = parseDebtDraft(
      'Emprestei 1500 reais para João em 5 parcelas de 300 dia 10',
      today,
    );
    expect(draft.direction).toBe('owed_to_me');
    expect(draft.kind).toBe('personal_loan');
    expect(draft.institution).toBe('João');
    expect(draft.principal).toBe(150_000);
    expect(draft.installments).toBe(5);
    expect(draft.installmentAmount).toBe(30_000);
    expect(draft.dueDay).toBe(10);
    expect(draft.firstDueDate).toBe('2027-01-10');
  });

  it('parses ongoing debt with paid installments and reports missing fields', () => {
    const draft = parseDebtDraft('Empréstimo Nubank 24x já paguei 6 parcelas de R$ 420,50', today);
    expect(draft.kind).toBe('bank_loan');
    expect(draft.institution).toBe('Nubank');
    expect(draft.installments).toBe(24);
    expect(draft.paidInstallments).toBe(6);
    expect(draft.installmentAmount).toBe(42_050);
    expect(draft.missing).toContain('data do próximo vencimento');
  });
});
