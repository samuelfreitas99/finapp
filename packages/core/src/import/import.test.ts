import { describe, expect, it } from 'vitest';
import {
  explainBalanceGap,
  hasNearbyMatch,
  importKeys,
  isGenericRulePattern,
  matchCategoryRule,
  parseCSVStatement,
  parseOFX,
  parseStatementAmount,
  parseStatementDate,
  isInvoicePaymentLine,
  reconcileStatement,
  stripStatementBoilerplate,
  suggestRulePattern,
  trigramSimilarity,
} from './index';

describe('parseStatementAmount', () => {
  it.each([
    ['1.234,56', 123456],
    ['-1234.56', -123456],
    ['R$ 10', 1000],
    ['1,234.56', 123456],
    ['(25,90)', -2590],
    ['-3,9', -390],
    ['12.5', 1250],
    ['1.234', 123400],
    ['+0,07', 7],
    ['0', 0],
  ])('%s → %i', (input, expected) => expect(parseStatementAmount(input)).toBe(expected));

  it('rejects text', () => {
    expect(parseStatementAmount('abc')).toBeNull();
    expect(parseStatementAmount('')).toBeNull();
    expect(parseStatementAmount('1,234,5678')).toBeNull();
  });
});

describe('parseStatementDate', () => {
  it('reads common formats and rejects impossible dates', () => {
    expect(parseStatementDate('05/10/2026')).toBe('2026-10-05');
    expect(parseStatementDate('5/10/26')).toBe('2026-10-05');
    expect(parseStatementDate('2026-10-05')).toBe('2026-10-05');
    expect(parseStatementDate('20261005120000[-3:BRT]')).toBe('2026-10-05');
    expect(parseStatementDate('31/02/2026')).toBeNull();
    expect(parseStatementDate('ontem')).toBeNull();
  });
});

const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20261003120000[-3:BRT]
<TRNAMT>-45,90
<FITID>abc123
<MEMO>COMPRA MERCADO SOL
</STMTTRN>
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20261005
<TRNAMT>3500.00
<FITID>def456
<NAME>SALARIO
<MEMO>Pagamento &amp; bonus
</STMTTRN>
<STMTTRN>
<DTPOSTED>20261006
<TRNAMT>0.00
<FITID>zero
<MEMO>ignorar
</STMTTRN>
</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

describe('parseOFX', () => {
  it('reads SGML statements without closing tags', () => {
    const r = parseOFX(OFX_SGML);
    expect(r.error).toBeNull();
    expect(r.entries).toEqual([
      { date: '2026-10-03', amount: -4590, description: 'COMPRA MERCADO SOL', fitId: 'abc123' },
      {
        date: '2026-10-05',
        amount: 350000,
        description: 'SALARIO Pagamento & bonus',
        fitId: 'def456',
      },
    ]);
  });

  it('reports files without transactions', () => {
    expect(parseOFX('<OFX></OFX>').error).toMatch(/Não encontrei/);
  });
});

describe('parseCSVStatement', () => {
  it('reads a Brazilian bank CSV (semicolon, comma decimals, quotes)', () => {
    const csv = [
      '﻿Data;Histórico;Valor',
      '03/10/2026;"PIX; JOAO";-120,50',
      '05/10/2026;Salário;3.500,00',
      'sem data;lixo;1,00',
    ].join('\n');
    const r = parseCSVStatement(csv);
    expect(r.entries).toEqual([
      { date: '2026-10-03', amount: -12050, description: 'PIX; JOAO', fitId: null },
      { date: '2026-10-05', amount: 350000, description: 'Salário', fitId: null },
    ]);
  });

  it('reads separate debit and credit columns and inverts on request', () => {
    const csv = 'Data,Descrição,Débito,Crédito\n2026-10-03,Luz,150.00,\n2026-10-04,Freela,,800.00';
    expect(parseCSVStatement(csv).entries.map((e) => e.amount)).toEqual([-15000, 80000]);
    const inverted = 'date,description,amount\n2026-10-03,Café,12.00';
    expect(parseCSVStatement(inverted, { invert: true }).entries[0]?.amount).toBe(-1200);
  });

  it('explains unknown layouts', () => {
    const r = parseCSVStatement('foo;bar\n1;2');
    expect(r.error).toMatch(/Não reconheci as colunas/);
    expect(r.error).toMatch(/foo, bar/);
  });
});

describe('importKeys', () => {
  it('uses FITID, and counts identical entries without it', () => {
    const e = { date: '2026-10-03', amount: -500, description: 'Café  Bom', fitId: null };
    expect(importKeys([{ ...e, fitId: 'X1' }, e, e])).toEqual([
      'fit:X1',
      '2026-10-03|-500|cafe bom#1',
      '2026-10-03|-500|cafe bom#2',
    ]);
  });
});

describe('category rules', () => {
  const rules = [
    { id: '1', pattern: 'mercado', categoryId: 'mercado' },
    { id: '2', pattern: 'mercado livre', categoryId: 'compras' },
  ];

  it('prefers the longest matching pattern, ignoring case and accents', () => {
    expect(matchCategoryRule('COMPRA MERCADO LIVRE 123', rules)?.categoryId).toBe('compras');
    expect(matchCategoryRule('Supermercado Sol', rules)?.categoryId).toBe('mercado');
    expect(matchCategoryRule('Padaria', rules)).toBeNull();
  });

  it('ignores generic banking-prefix rules when matching categories', () => {
    const poisoned = [
      { id: 'bad-1', pattern: 'transferencia enviada pelo', categoryId: 'food' },
      { id: 'bad-2', pattern: 'compra no debito', categoryId: 'food' },
      { id: 'bad-3', pattern: 'transferencia recebida pelo', categoryId: 'reimb' },
      { id: 'good', pattern: 'drogaria minas', categoryId: 'health' },
    ];
    expect(
      matchCategoryRule('Transferência enviada pelo Pix - Padaria Central', poisoned),
    ).toBeNull();
    expect(
      matchCategoryRule('Compra no débito - DROGARIA MINAS BRASIL', poisoned)?.categoryId,
    ).toBe('health');
  });

  it('strips Brazilian banking boilerplate and suggests merchant-only rule patterns', () => {
    expect(
      stripStatementBoilerplate(
        'Transferência enviada pelo Pix - UBER DO BRASIL TECNOLOGIA LTDA - 17.895.646/0001-87 - BCO ITAU (0341) Agência: 1 Conta: 123',
      ),
    ).toBe('uber do brasil tecnologia ltda');
    expect(stripStatementBoilerplate('Compra no débito - DROGARIA MINAS BRASIL')).toBe(
      'drogaria minas brasil',
    );
    expect(stripStatementBoilerplate('Compra no débito via NuPay - iFood')).toBe('ifood');
    expect(suggestRulePattern('Compra no débito - DROGARIA MINAS BRASIL')).toBe('drogaria minas');
    expect(
      suggestRulePattern('Transferência enviada pelo Pix - UBER DO BRASIL - 17.895.646/0001-87'),
    ).toBe('uber');
    expect(suggestRulePattern('Compra no débito via NuPay - iFood')).toBe('ifood');
    expect(suggestRulePattern('Pagamento recebido')).toBe('');
    expect(suggestRulePattern('Crédito em conta')).toBe('');
    expect(isGenericRulePattern('transferencia enviada pelo')).toBe(true);
    expect(isGenericRulePattern('compra no debito')).toBe(true);
    expect(isGenericRulePattern('drogaria minas')).toBe(false);
    expect(trigramSimilarity('uber', 'uber')).toBe(1);
    expect(trigramSimilarity('farmacia popular', 'padaria central')).toBeLessThan(0.3);
  });

  it('suggests a short pattern without numbers and boilerplate', () => {
    expect(suggestRulePattern('Pix Mercado Sol 12345 SP')).toBe('mercado sol sp');
    expect(suggestRulePattern('Café do Zé')).toBe('cafe ze');
  });
});

describe('hasNearbyMatch', () => {
  it('finds the same amount within the tolerance', () => {
    const existing = [{ date: '2026-10-03', amount: -4590 }];
    expect(hasNearbyMatch({ date: '2026-10-05', amount: -4590 }, existing)).toBe(true);
    expect(hasNearbyMatch({ date: '2026-10-06', amount: -4590 }, existing)).toBe(false);
    expect(hasNearbyMatch({ date: '2026-10-03', amount: -4000 }, existing)).toBe(false);
  });
});

describe('reconcileStatement', () => {
  const c = (
    id: string,
    date: string,
    amount: number,
    status: 'planned' | 'settled',
    extra: Partial<{ estimated: boolean; imported: boolean }> = {},
  ) => ({ id, date, amount, status, estimated: false, imported: false, ...extra });

  it('confirms a planned salary that arrived a few days early', () => {
    const out = reconcileStatement(
      [{ date: '2026-10-03', amount: 500000 }],
      [c('salario', '2026-10-07', 500000, 'planned')],
    );
    expect(out).toEqual([{ id: 'salario', kind: 'planned' }]);
  });

  it('accepts a different amount only for estimated planned items', () => {
    const luz = c('luz', '2026-10-10', -20000, 'planned', { estimated: true });
    const aluguel = c('aluguel', '2026-10-10', -150000, 'planned');
    expect(
      reconcileStatement(
        [
          { date: '2026-10-10', amount: -23500 },
          { date: '2026-10-10', amount: -150100 },
        ],
        [luz, aluguel],
      ),
    ).toEqual([{ id: 'luz', kind: 'planned' }, null]);
    // 40% a mais já não é a mesma conta.
    expect(reconcileStatement([{ date: '2026-10-10', amount: -28000 }], [luz])).toEqual([null]);
  });

  it('links a manual entry instead of creating it again, and flags old imports', () => {
    const out = reconcileStatement(
      [
        { date: '2026-10-02', amount: -5290 },
        { date: '2026-10-05', amount: -1000 },
      ],
      [
        c('mercado', '2026-10-01', -5290, 'settled'),
        c('cafe', '2026-10-05', -1000, 'settled', { imported: true }),
      ],
    );
    expect(out).toEqual([
      { id: 'mercado', kind: 'settled' },
      { id: 'cafe', kind: 'possible' },
    ]);
  });

  it('prefers the manual entry over the planned one, and uses each only once', () => {
    const out = reconcileStatement(
      [
        { date: '2026-10-10', amount: -9990 },
        { date: '2026-10-10', amount: -9990 },
        { date: '2026-10-10', amount: -9990 },
      ],
      [c('previsto', '2026-10-10', -9990, 'planned'), c('manual', '2026-10-09', -9990, 'settled')],
    );
    expect(out).toEqual([
      { id: 'manual', kind: 'settled' },
      { id: 'previsto', kind: 'planned' },
      null,
    ]);
  });

  it('never matches income with expense or far dates', () => {
    expect(
      reconcileStatement(
        [{ date: '2026-10-10', amount: 5000 }],
        [c('saida', '2026-10-10', -5000, 'settled'), c('longe', '2026-10-25', 5000, 'planned')],
      ),
    ).toEqual([null]);
  });

  it('uses wider 60% tolerance for debt installments and breaks ties by description overlap', () => {
    const jurosObra = {
      ...c('juros', '2026-11-10', -48363, 'planned', { estimated: true }),
      isDebt: true,
      description: 'Juros de obra Caixa',
    };
    // +50% variação aceita para parcela de financiamento/dívida (mas recusada para despesa comum).
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -72500, description: 'DEB AUT JUROS OBRA' }],
        [jurosObra],
      ),
    ).toEqual([{ id: 'juros', kind: 'planned' }]);

    const a = { ...c('internet', '2026-11-10', -10000, 'planned'), description: 'Internet Claro' };
    const b = { ...c('agua', '2026-11-10', -10000, 'planned'), description: 'Agua Copasa' };
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -10000, description: 'PGTO COPASA SANEAMENTO' }],
        [a, b],
      ),
    ).toEqual([{ id: 'agua', kind: 'planned' }]);
  });

  it('reconciles cross-account planned debt while preferring same-account and blocking unrelated estimated', () => {
    const crossDebt = {
      ...c('juros-nu', '2026-11-10', -48363, 'planned', { estimated: true }),
      isDebt: true,
      otherAccount: true,
      description: 'Apartamento Miami: Juros de obra (9/13)',
    };
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -52555, description: 'DEBITO PRESTACAO HAB' }],
        [crossDebt],
      ),
    ).toEqual([{ id: 'juros-nu', kind: 'planned' }]);

    // Mesma conta sempre vence outra conta.
    const sameAcc = {
      ...c('juros-cx', '2026-11-10', -48363, 'planned', { estimated: true }),
      isDebt: true,
      description: 'Juros de obra Caixa',
    };
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -52555, description: 'DEBITO PRESTACAO HAB' }],
        [crossDebt, sameAcc],
      ),
    ).toEqual([{ id: 'juros-cx', kind: 'planned' }]);

    // Despesa estimada comum em outra conta sem descrição semelhante não deve casar.
    const unrelatedEst = {
      ...c('luz-nu', '2026-11-10', -20000, 'planned', { estimated: true }),
      otherAccount: true,
      description: 'Conta de Luz',
    };
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -22000, description: 'FARMACIA POPULAR' }],
        [unrelatedEst],
      ),
    ).toEqual([null]);
  });

  it('never falsely reconciles unrelated transactions just by close or equal amount', () => {
    const seguro = {
      ...c('seguro', '2026-11-23', -6833, 'planned', { estimated: true }),
      description: 'Seguro Moto Inovar',
    };
    // Valor próximo (~9%) mas descrição totalmente diferente -> NÃO casa.
    expect(
      reconcileStatement(
        [{ date: '2026-11-20', amount: -6200, description: 'Pix - Padaria Central' }],
        [seguro],
      ),
    ).toEqual([null]);

    const aparelho = {
      ...c('aparelho', '2026-11-10', -12000, 'planned'),
      description: 'Manutenção Aparelho',
    };
    // Valor exato, mas 5 dias longe e sem descrição compatível -> NÃO casa.
    expect(
      reconcileStatement(
        [{ date: '2026-11-05', amount: -12000, description: 'Farmacia Sao Joao' }],
        [aparelho],
      ),
    ).toEqual([null]);

    // Em outra conta, nem mesmo valor exato no mesmo dia casa sem descrição compatível.
    expect(
      reconcileStatement(
        [{ date: '2026-11-10', amount: -12000, description: 'Restaurante Bom' }],
        [{ ...aparelho, otherAccount: true }],
      ),
    ).toEqual([null]);

    // Com palavra-chave real da descrição, casa normalmente mesmo em outra data.
    expect(
      reconcileStatement(
        [{ date: '2026-11-05', amount: -12000, description: 'Pix Clinica Aparelho Dental' }],
        [aparelho],
      ),
    ).toEqual([{ id: 'aparelho', kind: 'planned' }]);
  });

  it('reconciles truncated mutual-insurance boleto and salary portability entries', () => {
    const seguro = {
      ...c('seguro', '2026-11-23', -6833, 'planned', { estimated: true }),
      description: 'Seguro Moto Inovar',
    };
    expect(
      reconcileStatement(
        [
          {
            date: '2026-11-16',
            amount: -6792,
            description: 'ASSOCIACAO DE PROTECAO PATRIMONIAL MUTUALISTA INOV',
          },
        ],
        [seguro],
      ),
    ).toEqual([{ id: 'seguro', kind: 'planned' }]);

    const adiantamento = {
      ...c('adiantamento', '2026-11-13', 66000, 'planned'),
      description: 'Salário (Adiantamento)',
    };
    const salario = {
      ...c('salario', '2026-11-07', 154000, 'planned', { estimated: true }),
      description: 'Salário',
    };
    // Portabilidade de salário casa tanto adiantamento exato quanto salário variável.
    expect(
      reconcileStatement(
        [
          {
            date: '2026-11-16',
            amount: 66000,
            description: 'Transferência Recebida - FULANO - BANCO SICOOB S.A. (0756)',
            isSalaryPortability: true,
          },
          {
            date: '2026-11-06',
            amount: 175459,
            description: 'Transferência Recebida - FULANO - BANCO SICOOB S.A. (0756)',
            isSalaryPortability: true,
          },
        ],
        [adiantamento, salario],
      ),
    ).toEqual([
      { id: 'adiantamento', kind: 'planned' },
      { id: 'salario', kind: 'planned' },
    ]);

    // Mesmo sem flag de portabilidade, valor exato em deslocamento de fim de semana (±4 dias) casa.
    expect(
      reconcileStatement(
        [{ date: '2026-11-16', amount: 66000, description: 'Transferência Recebida' }],
        [adiantamento],
      ),
    ).toEqual([{ id: 'adiantamento', kind: 'planned' }]);

    // Sem descrição compatível, 6 dias continua fora da janela.
    expect(
      reconcileStatement(
        [{ date: '2026-11-19', amount: 66000, description: 'Transferência Recebida' }],
        [adiantamento],
      ),
    ).toEqual([null]);

    // 13º salário no fim de novembro (30/11) NÃO pode casar com salário previsto de dezembro (07/12).
    const salarioDez = {
      ...c('salario-dez', '2026-12-07', 154000, 'planned', { estimated: true }),
      description: 'Salário (Salário)',
    };
    expect(
      reconcileStatement(
        [
          {
            date: '2026-11-30',
            amount: 134794,
            description: 'Transferência Recebida - FULANO - BANCO SICOOB S.A. (0756)',
            isSalaryPortability: true,
          },
        ],
        [salarioDez],
      ),
    ).toEqual([null]);
  });

  it('combines Histórico and Descrição columns in Banco Inter CSV statements', () => {
    const interCsv = [
      'Data Lançamento;Histórico;Descrição;Valor;Saldo',
      '10/11/2026;Pix enviado;MARIA SILVA;-150,00;1.200,00',
      '11/11/2026;Pix recebido;JOAO SOUZA;300,00;1.500,00',
    ].join('\n');
    const parsed = parseCSVStatement(interCsv);
    expect(parsed.error).toBeNull();
    expect(parsed.entries.map((e) => [e.description, e.amount])).toEqual([
      ['Pix enviado - MARIA SILVA', -15000],
      ['Pix recebido - JOAO SOUZA', 30000],
    ]);
  });

  it('disambiguates repeated FITIDs within the same OFX statement deterministically', () => {
    expect(
      importKeys([
        { date: '2026-10-01', description: 'A', amount: -100, fitId: 'DUP1' },
        { date: '2026-10-01', description: 'B', amount: -200, fitId: 'DUP1' },
        { date: '2026-10-01', description: 'C', amount: -300, fitId: 'DUP1' },
      ]),
    ).toEqual(['fit:DUP1|2026-10-01|-100', 'fit:DUP1|2026-10-01|-200', 'fit:DUP1']);
  });

  it('does not reconcile unrelated settled card purchases far apart with same amount', () => {
    const manual = {
      id: 'm1',
      date: '2026-10-02',
      amount: -5000,
      description: 'Uber Viagem',
      status: 'settled' as const,
      estimated: false,
      imported: false,
    };
    // 26 dias depois e descrição diferente: NÃO casa.
    expect(
      reconcileStatement(
        [{ date: '2026-10-28', amount: -5000, description: 'Farmacia Central' }],
        [manual],
        { plannedDays: Infinity, settledDays: Infinity },
      ),
    ).toEqual([null]);
    // Próxima (≤ 5 dias) ou mesma descrição: casa normalmente.
    expect(
      reconcileStatement(
        [{ date: '2026-10-28', amount: -5000, description: 'Uber Viagem' }],
        [manual],
        { plannedDays: Infinity, settledDays: Infinity },
      ),
    ).toEqual([{ id: 'm1', kind: 'settled' }]);
  });
});

describe('card invoice helpers', () => {
  it('reads the Nubank card CSV (date,title,amount) and spots the invoice payment', () => {
    const csv =
      'date,title,amount\n2026-09-28,Mercado Sol,52.90\n2026-09-30,Pagamento recebido,-1200.00';
    const parsed = parseCSVStatement(csv, { invert: true });
    expect(parsed.entries.map((e) => [e.description, e.amount])).toEqual([
      ['Mercado Sol', -5290],
      ['Pagamento recebido', 120000],
    ]);
    expect(isInvoicePaymentLine('Pagamento recebido', 120000)).toBe(true);
    expect(isInvoicePaymentLine('Pagamento da fatura de novembro/2026', -4370, 'card')).toBe(true);
    expect(isInvoicePaymentLine('Estorno Mercado', 5290)).toBe(false);
    expect(isInvoicePaymentLine('Pagamento recebido', -100)).toBe(false);
  });

  it('spots card invoice payments on account statements without false positives', () => {
    for (const line of [
      'Pagamento de fatura',
      'Pagamento de fatura do cartão',
      'PAGAMENTO FATURA',
      'PAG FAT CARTAO',
      'PGTO FATURA NUBANK',
      'Fatura cartão Inter',
    ]) {
      expect(isInvoicePaymentLine(line, -45000, 'account'), line).toBe(true);
    }
    for (const line of [
      'Pagamento de boleto',
      'Pagamento efetuado - Aluguel',
      'Pagamento de fatura - Energia Enel',
      'Fatura água Sabesp',
      'Compra no débito - SUPERMERCADOS BH',
    ]) {
      expect(isInvoicePaymentLine(line, -45000, 'account'), line).toBe(false);
    }
    // Estorno/crédito positivo na conta não é pagamento de fatura.
    expect(isInvoicePaymentLine('Pagamento de fatura', 45000, 'account')).toBe(false);
  });

  it('matches by amount inside the invoice, whatever the date', () => {
    const out = reconcileStatement(
      [{ date: '2026-03-10', amount: -10000 }],
      [
        {
          id: 'parcela',
          date: '2026-09-10',
          amount: -10000,
          status: 'settled',
          estimated: false,
          imported: false,
        },
      ],
      { plannedDays: Infinity, settledDays: Infinity },
    );
    expect(out).toEqual([{ id: 'parcela', kind: 'settled' }]);
  });
});

describe('parseOFX ledgerBalance', () => {
  it('reads LEDGERBAL BALAMT and DTASOF (including negative or zero)', () => {
    const ofx = `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><DTPOSTED>20261003<TRNAMT>-100.00<FITID>1<MEMO>Compra</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL>
<BALAMT>1542.37
<DTASOF>20261031120000[-3:BRT]
</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;
    const r = parseOFX(ofx);
    expect(r.error).toBeNull();
    expect(r.ledgerBalance).toEqual({ amount: 154237, date: '2026-10-31' });
  });

  it('returns null ledgerBalance when absent', () => {
    expect(parseOFX(OFX_SGML).ledgerBalance).toBeNull();
  });
});

describe('explainBalanceGap', () => {
  it('finds exact 1-item, 2-item and 3-item matches preferring fewer items and planned entries', () => {
    const candidates = [
      {
        id: 'p1',
        kind: 'planned' as const,
        date: '2026-11-10',
        description: 'Juros de obra',
        amount: 48363,
        effect: -48363,
      },
      {
        id: 'p2',
        kind: 'planned' as const,
        date: '2026-11-15',
        description: 'Internet',
        amount: 10000,
        effect: -10000,
      },
      {
        id: 'd1',
        kind: 'possible_duplicate' as const,
        date: '2026-11-05',
        description: 'Café',
        amount: 1500,
        effect: 1500,
      },
      {
        id: 'e1',
        kind: 'extra_settled' as const,
        date: '2026-11-01',
        description: 'Lançamento extra',
        amount: 38363,
        effect: -38363,
      },
    ];
    // 1-item exact match (-48363) wins over 2-item match (-10000 + -38363 = -48363).
    const r1 = explainBalanceGap(-48363, candidates);
    expect(r1[0]?.items.map((i) => i.id)).toEqual(['p1']);
    expect(r1[1]?.items.map((i) => i.id).sort()).toEqual(['e1', 'p2']);

    // 3-item match: -48363 + -10000 + 1500 = -56863
    const r3 = explainBalanceGap(-56863, candidates);
    expect(r3).toHaveLength(1);
    expect(r3[0]?.items.map((i) => i.id).sort()).toEqual(['d1', 'p1', 'p2']);

    // Zero gap or unmatched gap returns empty
    expect(explainBalanceGap(0, candidates)).toEqual([]);
    expect(explainBalanceGap(-99999, candidates)).toEqual([]);
  });
});

describe('importKeys (deterministic repeated FITIDs)', () => {
  it('assigns identical keys regardless of file order for purchase + partial refunds', () => {
    const debit = {
      date: '2026-12-24',
      amount: -5455,
      description: 'Shopee *Wnshop',
      fitId: 'same-fitid',
    };
    const r1 = {
      date: '2026-12-25',
      amount: 2242,
      description: 'Crédito Shopee',
      fitId: 'same-fitid',
    };
    const r2 = {
      date: '2026-12-26',
      amount: 1707,
      description: 'Crédito Shopee',
      fitId: 'same-fitid',
    };
    const r3 = {
      date: '2026-12-27',
      amount: 1506,
      description: 'Crédito Shopee',
      fitId: 'same-fitid',
    };
    const keysA = importKeys([r3, r2, r1, debit]);
    const keysB = importKeys([debit, r1, r2, r3]);
    expect(keysA[3]).toBe('fit:same-fitid');
    expect(keysB[0]).toBe('fit:same-fitid');
    expect([...keysA].sort()).toEqual([...keysB].sort());
    expect(keysA).toContain('fit:same-fitid|2026-12-25|2242');
    expect(keysA).toContain('fit:same-fitid|2026-12-26|1707');
    expect(keysA).toContain('fit:same-fitid|2026-12-27|1506');
  });
});

describe('reconcileStatement (card installment rounding)', () => {
  it('reconciles auto-settled card installments with a few cents difference', () => {
    const [match] = reconcileStatement(
      [{ date: '2026-12-21', amount: -1798, description: 'Havan - Parcela 2/5' }],
      [
        {
          id: 'inst-2',
          date: '2027-01-20',
          amount: -1802,
          status: 'settled',
          description: 'Havan (2/5)',
          estimated: true,
          isInstallment: true,
          imported: false,
        },
      ],
      { plannedDays: Infinity, settledDays: Infinity },
    );
    expect(match).toEqual({ id: 'inst-2', kind: 'settled' });
  });
});
