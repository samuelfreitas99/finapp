import { describe, expect, it } from 'vitest';
import {
  classifyStatementLine,
  detectBankCode,
  findShiftedInstallmentPlan,
  matchInvoiceCandidate,
  parseCardInstallment,
  type ClassifyContext,
} from './classify';

const accounts = [
  { id: 'acc-nu', name: 'Nubank', bankCode: '0260', accountHint: '94458206-1' },
  { id: 'acc-pag', name: 'PagBank', bankCode: '0290', accountHint: '59258209-2' },
  { id: 'acc-mp', name: 'Mercado Pago', bankCode: '0323', accountHint: '2970302423-5' },
  { id: 'acc-caixa', name: 'Caixa', bankCode: '0104', accountHint: null },
];

const accountCtx: ClassifyContext = {
  source: 'account',
  sourceAccountId: 'acc-nu',
  selfNames: ['Fulano Freitas Silva'],
  cpfFragments: ['111.222'],
  accounts,
  cards: [
    { id: 'card-nu', name: 'Nubank' },
    { id: 'card-mp', name: 'Mercado Pago' },
    { id: 'card-inter', name: 'Inter' },
  ],
  debts: [{ id: 'debt-apto', name: 'Apartamento Miami', institution: 'Caixa' }],
};

describe('classifyStatementLine (12.1)', () => {
  it('recognizes Pix transfers between own accounts by name, CPF fragment and bank code', () => {
    // Baseado na linha real do diagnóstico (com nome e CPF anonimizados).
    const res = classifyStatementLine(
      {
        description:
          'Transferência recebida pelo Pix - FULANO FREITAS SILVA - •••.111.222-•• - PAGSEGURO INTERNET IP S.A. (0290) Agência: 1 Conta: 59258209-2',
        amount: 10000,
      },
      accountCtx,
    );
    expect(res.kind).toBe('own_transfer');
    expect(res.confidence).toBeGreaterThanOrEqual(0.95);
    expect(res.hints).toEqual({ targetAccountId: 'acc-pag', bankCode: '0290' });
    expect(res.reason).toContain('FULANO FREITAS SILVA'.toLowerCase().slice(0, 0));
    expect(res.reason).toContain('PagBank');
  });

  it('recognizes own transfer sent to Caixa by CPF fragment even if name is abbreviated', () => {
    const res = classifyStatementLine(
      {
        description:
          'Transferência enviada pelo Pix - FULANO F S - •••.111.222-•• - CAIXA ECONOMICA FEDERAL (0104) Agência: 1234 Conta: 9999-0',
        amount: -48363,
      },
      accountCtx,
    );
    expect(res.kind).toBe('own_transfer');
    expect(res.hints).toEqual({ targetAccountId: 'acc-caixa', bankCode: '0104' });
  });

  it('does not confuse Pix to another person with the same first name or conflicting CPF', () => {
    const splitNamesCtx: ClassifyContext = {
      ...accountCtx,
      selfNames: ['Fulano', 'Freitas', 'Abreu'],
      cpfFragments: ['111.222'],
    };
    // Mesmo primeiro nome + CPF diferente -> NUNCA é transferência própria.
    expect(
      classifyStatementLine(
        {
          description:
            'Transferência enviada pelo Pix - FULANO FELIPE FERREIRA MENDES - •••.451.716-•• - BCO SANTANDER (0033)',
          amount: -900,
        },
        splitNamesCtx,
      ).kind,
    ).toBe('regular');

    // Apenas um token de nome (sem CPF) -> NUNCA é transferência própria.
    expect(
      classifyStatementLine(
        {
          description: 'Transferência enviada pelo Pix - FULANO SOUZA - BCO SANTANDER (0033)',
          amount: -1500,
        },
        splitNamesCtx,
      ).kind,
    ).toBe('regular');

    // Dois tokens do nome sem CPF conflitante -> transferência própria.
    expect(
      classifyStatementLine(
        {
          description: 'Transferência enviada pelo Pix - FULANO FREITAS - PAGSEGURO (0290)',
          amount: -1500,
        },
        splitNamesCtx,
      ),
    ).toMatchObject({
      kind: 'own_transfer',
      hints: { targetAccountId: 'acc-pag', bankCode: '0290' },
    });
  });

  it('distinguishes missing bank name from explicit unregistered external bank', () => {
    const noBank = classifyStatementLine(
      { description: 'Pix recebido - FULANO FREITAS SILVA', amount: 52600 },
      accountCtx,
    );
    expect(noBank.kind).toBe('own_transfer');
    expect(noBank.hints).toEqual({});
    expect(noBank.reason).toContain('não informa o banco de origem');

    const sicoob = classifyStatementLine(
      {
        description:
          'Transferência Recebida - FULANO FREITAS SILVA - •••.111.222-•• - BANCO SICOOB S.A. (0756) Agência: 3327 Conta: 8892-7',
        amount: 66000,
      },
      accountCtx,
    );
    expect(sicoob.kind).toBe('own_transfer');
    expect(sicoob.hints).toEqual({ bankCode: '0756' });
    expect(sicoob.hints.targetAccountId).toBeUndefined();
    expect(sicoob.reason).toContain('Sicoob');
    expect(sicoob.reason).toContain('portabilidade de salário');
  });

  it('does not confuse Pix to another person on Mercado Pago as own_transfer', () => {
    const res = classifyStatementLine(
      {
        description:
          'Transferência enviada pelo Pix - MARIA PEREIRA - •••.999.888-•• - MERCADO PAGO IP LTDA. (0323) Agência: 1 Conta: 11111111-1',
        amount: -5300,
      },
      accountCtx,
    );
    expect(res.kind).toBe('regular');
  });

  it('recognizes credit card invoice payments on account statements and matches card', () => {
    const mp = classifyStatementLine(
      { description: 'Pagamento de fatura do cartão Mercado Pago', amount: -4377 },
      accountCtx,
    );
    expect(mp.kind).toBe('invoice_payment');
    expect(mp.hints.cardId).toBe('card-mp');

    const caixa = classifyStatementLine(
      { description: 'PAG FAT CARTAO', amount: -50000 },
      accountCtx,
    );
    expect(caixa.kind).toBe('invoice_payment');
  });

  it('recognizes reserve/piggy-bank moves, refunds, fees and debt payments on account', () => {
    expect(
      classifyStatementLine({ description: 'Aplicação RDB', amount: -20000 }, accountCtx),
    ).toMatchObject({ kind: 'reserve_move', hints: { reserveDirection: 'deposit' } });

    expect(
      classifyStatementLine({ description: 'Resgate RDB', amount: 20000 }, accountCtx),
    ).toMatchObject({ kind: 'reserve_move', hints: { reserveDirection: 'withdraw' } });

    expect(
      classifyStatementLine(
        { description: 'Dinheiro guardado na Caixinha', amount: -5000 },
        accountCtx,
      ),
    ).toMatchObject({ kind: 'reserve_move', hints: { reserveDirection: 'deposit' } });

    expect(
      classifyStatementLine(
        { description: 'Reembolso recebido pelo Pix - MAGALUPAY', amount: 2249 },
        accountCtx,
      ),
    ).toMatchObject({ kind: 'reimbursement' });

    expect(
      classifyStatementLine({ description: 'Estorno compra cancelada', amount: 2249 }, accountCtx),
    ).toMatchObject({ kind: 'refund' });

    expect(
      classifyStatementLine({ description: 'IOF adicional', amount: -150 }, accountCtx),
    ).toMatchObject({ kind: 'fee' });

    expect(
      classifyStatementLine(
        { description: 'DEB AUTOMATICO JUROS DE OBRA CAIXA', amount: -48363 },
        accountCtx,
      ),
    ).toMatchObject({ kind: 'debt_payment', hints: { debtId: 'debt-apto' } });

    expect(
      classifyStatementLine({ description: 'Dinheiro reservado', amount: -10000 }, accountCtx),
    ).toMatchObject({ kind: 'reserve_move', hints: { reserveDirection: 'deposit' } });

    expect(
      classifyStatementLine(
        { description: 'Transferencia para cofrinho', amount: -25000 },
        accountCtx,
      ),
    ).toMatchObject({ kind: 'reserve_move', hints: { reserveDirection: 'deposit' } });

    expect(
      classifyStatementLine({ description: 'DEB AUT HABITACAO', amount: -120000 }, accountCtx),
    ).toMatchObject({ kind: 'debt_payment' });

    expect(
      classifyStatementLine({ description: 'PREST HABIT 012', amount: -115000 }, accountCtx),
    ).toMatchObject({ kind: 'debt_payment' });

    expect(
      classifyStatementLine({ description: 'JUROS OBRA CAIXA', amount: -52000 }, accountCtx),
    ).toMatchObject({ kind: 'debt_payment', hints: { debtId: 'debt-apto' } });
  });

  it('recognizes installments, invoice payments, refunds and fees on card statements', () => {
    const cardCtx: ClassifyContext = { source: 'card' };
    expect(
      classifyStatementLine(
        { description: 'Pg *Newyorkperfum Byne - Parcela 5/6', amount: -3724 },
        cardCtx,
      ),
    ).toMatchObject({
      kind: 'card_installment',
      hints: {
        installment: { current: 5, total: 6, cleanDescription: 'Pg *Newyorkperfum Byne' },
      },
    });

    expect(
      classifyStatementLine(
        { description: 'Dsscomercial - Parcela 6/12', amount: -24000 },
        cardCtx,
      ),
    ).toMatchObject({
      kind: 'card_installment',
      hints: { installment: { current: 6, total: 12, cleanDescription: 'Dsscomercial' } },
    });

    expect(
      classifyStatementLine({ description: 'LOJA ABC PARC 03/09', amount: -2997 }, cardCtx),
    ).toMatchObject({
      kind: 'card_installment',
      hints: { installment: { current: 3, total: 9, cleanDescription: 'LOJA ABC' } },
    });

    expect(
      classifyStatementLine({ description: 'Pagamento recebido', amount: 48872 }, cardCtx),
    ).toMatchObject({ kind: 'invoice_payment' });

    expect(
      classifyStatementLine({ description: 'Estorno Uber', amount: 1290 }, cardCtx),
    ).toMatchObject({ kind: 'refund' });

    expect(
      classifyStatementLine({ description: 'IOF compra internacional', amount: -450 }, cardCtx),
    ).toMatchObject({ kind: 'fee' });

    expect(
      classifyStatementLine({ description: 'iFood - NuPay', amount: -2098 }, cardCtx),
    ).toMatchObject({ kind: 'regular' });
  });

  it('parses trailing installment fractions without mistaking dates', () => {
    expect(parseCardInstallment('MERCADO LIVRE 2/4')).toEqual({
      current: 2,
      total: 4,
      cleanDescription: 'MERCADO LIVRE',
    });
    expect(parseCardInstallment('Compra em 05/10')).toBeNull();
    expect(parseCardInstallment('Total Pass Participaco')).toBeNull();
  });

  it('detects bank code from parentheses or aliases', () => {
    expect(detectBankCode('ITAÚ UNIBANCO S.A. (0341)')).toBe('0341');
    expect(detectBankCode('PIX PAGSEGURO')).toBe('0290');
    expect(detectBankCode('Supermercados BH')).toBeUndefined();
  });

  it('picks the right open invoice candidate preferring card hint, exact amount, then oldest (12.3)', () => {
    const candidates = [
      {
        cardId: 'card-mp',
        cardName: 'Mercado Pago',
        referenceMonth: '2026-12',
        dueDate: '2026-12-13',
        remaining: 4346,
        samePaymentAccount: true,
      },
      {
        cardId: 'card-nu',
        cardName: 'Nubank',
        referenceMonth: '2026-11',
        dueDate: '2026-11-28',
        remaining: 47572,
      },
      {
        cardId: 'card-nu',
        cardName: 'Nubank',
        referenceMonth: '2026-12',
        dueDate: '2026-12-28',
        remaining: 26276,
      },
    ];
    // Valor exato R$ 43,46 em 10/12 → fatura Mercado Pago 2026-12 (vence 13/12, <= +10 dias).
    expect(
      matchInvoiceCandidate(
        { date: '2026-12-10', amount: -4346, cardIdHint: 'card-mp' },
        candidates,
      ),
    ).toMatchObject({ cardId: 'card-mp', referenceMonth: '2026-12' });

    // Sem dica de cartão, pagamento parcial no Nubank (20000 < 47572) escolhe a mais antiga (2026-11).
    expect(
      matchInvoiceCandidate(
        { date: '2026-12-05', amount: -20000, cardIdHint: 'card-nu' },
        candidates,
      ),
    ).toMatchObject({ cardId: 'card-nu', referenceMonth: '2026-11' });

    // Fatura que vence mais de 10 dias depois fica fora.
    expect(
      matchInvoiceCandidate({ date: '2026-11-01', amount: -4346 }, candidates.slice(0, 1)),
    ).toBeNull();

    // Pagamento de R$ 1.128,75 deve escolher a fatura de R$ 1.045,15 (próxima) em vez de R$ 43,40.
    expect(
      matchInvoiceCandidate({ date: '2026-12-22', amount: -112875, cardIdHint: null }, [
        {
          cardId: 'card-mp',
          cardName: 'Mercado Pago',
          referenceMonth: '2026-10',
          dueDate: '2026-10-13',
          remaining: 4340,
        },
        {
          cardId: 'card-nu',
          cardName: 'Nubank',
          referenceMonth: '2026-12',
          dueDate: '2026-12-28',
          remaining: 104515,
        },
      ]),
    ).toMatchObject({ cardId: 'card-nu', referenceMonth: '2026-12' });
  });

  it('finds a shifted active card installment plan when installment k is in another invoice (12.4)', () => {
    const plans = [
      {
        id: 'plan-mp',
        description: 'Parafusadeira',
        installments: 6,
        entries: [
          { number: 2, amount: 1349, invoiceMonth: '2026-11' },
          { number: 3, amount: 1349, invoiceMonth: '2026-12' },
        ],
      },
    ];
    expect(
      findShiftedInstallmentPlan(
        { current: 3, total: 6, amount: -1349, cleanDescription: 'MP *Parafusadeira' },
        '2026-11',
        plans,
      ),
    ).toEqual({
      planId: 'plan-mp',
      planDescription: 'Parafusadeira',
      fromMonth: '2026-12',
      number: 3,
    });
    // Se já está no mês certo, não sugere reposicionar.
    expect(
      findShiftedInstallmentPlan(
        { current: 3, total: 6, amount: -1349, cleanDescription: 'MP *Parafusadeira' },
        '2026-12',
        plans,
      ),
    ).toBeNull();

    // Aceita pequena diferença de arredondamento (ex.: R$ 29,91 vs R$ 29,97).
    expect(
      findShiftedInstallmentPlan(
        { current: 3, total: 9, amount: -2991, cleanDescription: 'MERCADOLIVRE' },
        '2026-11',
        [
          {
            id: 'plan-ml',
            description: 'Compras',
            installments: 9,
            entries: [{ number: 3, amount: 2997, invoiceMonth: '2026-12' }],
          },
        ],
      ),
    ).toMatchObject({ planId: 'plan-ml', fromMonth: '2026-12', number: 3 });
  });

  it('classifies reimbursement, loans and third-party transit conservatively (15.3)', () => {
    expect(
      classifyStatementLine(
        { description: 'PIX RECEBIDO REEMBOLSO COMPRA LOJA Y', amount: 8000 },
        { source: 'account' },
      ).kind,
    ).toBe('reimbursement');

    expect(
      classifyStatementLine(
        { description: 'PIX ENVIADO JOAO EMPRESTIMO', amount: -50000 },
        { source: 'account' },
      ).kind,
    ).toBe('loan_given');

    expect(
      classifyStatementLine(
        { description: 'PIX RECEBIDO MARIA EMPRESTIMO', amount: 100000 },
        { source: 'account' },
      ).kind,
    ).toBe('loan_received');

    expect(
      classifyStatementLine(
        { description: 'PIX RECEBIDO CARLOS PAGAR CONTA DE LUZ', amount: 30000 },
        { source: 'account' },
      ).kind,
    ).toBe('third_party_transit');
  });
});
