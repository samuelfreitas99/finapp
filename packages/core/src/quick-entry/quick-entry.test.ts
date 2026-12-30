import { describe, expect, it } from 'vitest';
import { parseQuickEntry } from './index';

const ctx = {
  today: '2026-12-29',
  accounts: [
    { id: 'acc-nu', name: 'Nubank' },
    { id: 'acc-itau', name: 'Itaú' },
  ],
  cards: [{ id: 'card-nu', name: 'Nubank' }],
  categories: [
    { id: 'cat-merc', name: 'Mercado', kind: 'expense' as const },
    { id: 'cat-casa', name: 'Contas da casa', kind: 'expense' as const },
    { id: 'cat-sal', name: 'Salário', kind: 'income' as const },
  ],
  contacts: [
    { id: 'c-joao', name: 'João' },
    { id: 'c-maria', name: 'Maria' },
  ],
};

describe('parseQuickEntry (15.6)', () => {
  it('parses natural pt-BR expense with decimal cents, today and account', () => {
    const r = parseQuickEntry('Gastei 52,90 no mercado hoje pelo Nubank', ctx);
    expect(r.kind).toBe('expense');
    expect(r.amount).toBe(5290);
    expect(r.date).toBe('2026-12-29');
    expect(r.accountId).toBe('acc-nu');
    expect(r.categoryId).toBe('cat-merc');
  });

  it('parses salary income with Brazilian thousands separator', () => {
    const r = parseQuickEntry('Recebi 3.000 de salário', ctx);
    expect(r.kind).toBe('income');
    expect(r.amount).toBe(300000);
    expect(r.categoryId).toBe('cat-sal');
  });

  it('parses loans, transfers, installments and relative dates', () => {
    const loan = parseQuickEntry('Emprestei 200 reais para João', ctx);
    expect(loan.kind).toBe('loan_given');
    expect(loan.amount).toBe(20000);
    expect(loan.contactId).toBe('c-joao');

    const tr = parseQuickEntry('Transferi 500 do Itaú para o Nubank ontem', ctx);
    expect(tr.kind).toBe('transfer');
    expect(tr.amount).toBe(50000);
    expect(tr.accountId).toBe('acc-itau');
    expect(tr.toAccountId).toBe('acc-nu');
    expect(tr.date).toBe('2026-12-28');

    const inst = parseQuickEntry('Paguei 600 de internet em 3x no cartão Nubank', ctx);
    expect(inst.amount).toBe(60000);
    expect(inst.installments).toBe(3);
    expect(inst.cardId).toBe('card-nu');
    expect(inst.categoryId).toBe('cat-casa');
  });

  it('strips informal date phrases and matched account name without garbage description', () => {
    const r = parseQuickEntry('Gastei 52,90 dia 27/12 no nubank', ctx);
    expect(r.kind).toBe('expense');
    expect(r.amount).toBe(5290);
    expect(r.date).toBe('2026-12-27');
    expect(r.accountId).toBe('acc-nu');
    expect(r.description).toBe('');
    expect(r.missingFields).toContain('description');

    const tomorrow = parseQuickEntry('Paguei 80 de mercado amanhã no nubank', ctx);
    expect(tomorrow.date).toBe('2026-12-30');
    expect(tomorrow.description).toBe('Mercado');

    const afterTomorrow = parseQuickEntry('Paguei 80 de mercado depois de amanhã no nubank', ctx);
    expect(afterTomorrow.date).toBe('2026-12-31');
  });

  it('handles informal Brazilian Portuguese edge cases (20.3)', () => {
    const qtyAndPrice = parseQuickEntry('Comprei 2 camisas por R$ 150', ctx);
    expect(qtyAndPrice.amount).toBe(15000);

    const innerPrep = parseQuickEntry('Gastei 18 no pão de queijo', ctx);
    expect(innerPrep.amount).toBe(1800);
    expect(innerPrep.description).toBe('Pão de queijo');

    const thirdPartySend = parseQuickEntry('Mandei 100 para João', ctx);
    expect(thirdPartySend.kind).toBe('expense');
    expect(thirdPartySend.contactId).toBe('c-joao');

    const nextYear = parseQuickEntry('Paguei 90 de internet dia 05/01', ctx);
    expect(nextYear.date).toBe('2027-01-05');

    const instCard = parseQuickEntry('Comprei 600 em 3x no Nubank', ctx);
    expect(instCard.installments).toBe(3);
    expect(instCard.cardId).toBe('card-nu');
    expect(instCard.accountId).toBeNull();
  });
});
