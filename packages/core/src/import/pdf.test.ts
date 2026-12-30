import { describe, expect, it } from 'vitest';
import { parseBrazilianPdfStatement } from './pdf';

describe('parseBrazilianPdfStatement (15.8)', () => {
  it('parses generic, Nubank, Caixa and Inter Brazilian PDF text lines', () => {
    const sample = [
      'EXTRATO CONTA CORRENTE - TITULAR TESTE',
      'Saldo anterior R$ 1.000,00',
      '05/12/2026 PAGAMENTO SALARIO EMPRESA +R$ 4.500,00',
      '10/12/2026 SUPERMERCADO CARREFOUR -R$ 328,40',
      '12/12 PADARIA PAO QUENTE R$ 18,50 D',
      '15 dez 2026 Pix recebido Maria +R$ 200,00',
      'Saldo final do dia R$ 5.353,10',
    ].join('\n');

    const res = parseBrazilianPdfStatement(sample, 2026);
    expect(res.entries).toEqual([
      { date: '2026-12-05', description: 'PAGAMENTO SALARIO EMPRESA', amount: 450000, fitId: null },
      { date: '2026-12-10', description: 'SUPERMERCADO CARREFOUR', amount: -32840, fitId: null },
      { date: '2026-12-12', description: 'PADARIA PAO QUENTE', amount: -1850, fitId: null },
      { date: '2026-12-15', description: 'Pix recebido Maria', amount: 20000, fitId: null },
    ]);
  });

  it('parses Caixa two-column amount + running balance lines without confusing balance with amount', () => {
    const caixa = [
      'CAIXA ECONOMICA FEDERAL - EXTRATO POR PERIODO',
      '07/11/2026 000000 PIX RECEBIDO 500,00 C 1.500,00 C',
      '10/11/2026 DEB AUT JUROS OBRA 483,63 D 1.016,37 C',
    ].join('\n');

    const res = parseBrazilianPdfStatement(caixa, 2026);
    expect(res.entries).toEqual([
      { date: '2026-11-07', description: 'PIX RECEBIDO', amount: 50000, fitId: null },
      { date: '2026-11-10', description: 'DEB AUT JUROS OBRA', amount: -48363, fitId: null },
    ]);
    expect(res.ledgerBalance).toEqual({ amount: 101637, date: '2026-11-10' });
  });

  it('parses Mercado Pago PDF invoice lines and ignores summary rows', () => {
    const mp = [
      'FATURA CARTAO MERCADO PAGO',
      'Total da fatura R$ 1.245,90',
      'Pagamento minimo R$ 186,88',
      '15/11 MERCADOLIVRE*LOJA 2/6 R$ 45,90',
      '18/11/2026 UBER*TRIP 24,50',
      'Limite disponivel R$ 3.000,00',
    ].join('\n');

    const res = parseBrazilianPdfStatement(mp, 2026);
    expect(res.entries).toEqual([
      { date: '2026-11-15', description: 'MERCADOLIVRE*LOJA 2/6', amount: 4590, fitId: null },
      { date: '2026-11-18', description: 'UBER*TRIP', amount: 2450, fitId: null },
    ]);

    // Com invert: true (fatura de cartão), compras viram valores negativos (despesas).
    const inverted = parseBrazilianPdfStatement(mp, 2026, { invert: true });
    expect(inverted.entries.map((e) => e.amount)).toEqual([-4590, -2450]);
  });

  it('parses Caixa multi-line text layout, glued D/C signs, negative trailing signs and Saldo atual', () => {
    const multiline = [
      'CAIXA ECONOMICA FEDERAL',
      '07/11/2026',
      'PIX RECEBIDO',
      '1.000,00C',
      '1.500,00C',
      '10/11/2026',
      'DEB AUT HABITACAO',
      '483,63D',
      '1.016,37C',
      '12/11/2026',
      'TARIFA MENSAL',
      '15,00-',
      'Saldo atual R$ 1.001,37',
    ].join('\n');

    const res = parseBrazilianPdfStatement(multiline, 2026);
    expect(res.entries).toEqual([
      { date: '2026-11-07', description: 'PIX RECEBIDO', amount: 100000, fitId: null },
      { date: '2026-11-10', description: 'DEB AUT HABITACAO', amount: -48363, fitId: null },
      { date: '2026-11-12', description: 'TARIFA MENSAL', amount: -1500, fitId: null },
    ]);
    expect(res.ledgerBalance).toEqual({ amount: 100137, date: '2026-11-10' });
  });

  it('parses real Caixa OCR layout with timestamps, SALDO DIA and newest-first order', () => {
    const caixaOcr = [
      'CAIXA',
      'Extrato por período',
      'SALDO ANTERIOR R$ 6,37 C',
      'Lançamentos Nr. Doc Histórico/Complemento Favorecido CPF/CNPJ Valor Saldo',
      '10/11/2026 - 00:00:00 000000 SALDO DIA 0,00 C 6,82 C',
      '10/11/2026 - 05:15:37 000000 DEBITO PRESTACAO HAB 525,55 D 6,82 C',
      '09/11/2026 - 00:00:00 000000 SALDO DIA 0,00 C 532,37 C',
      '07/11/2026 - 15:13:11 071513 CRED PIX CHAVE Fulano ***.111.222*** 526,00 C 532,37 C',
    ].join('\n');

    const res = parseBrazilianPdfStatement(caixaOcr, 2026);
    expect(res.entries).toEqual([
      { date: '2026-11-10', description: 'DEBITO PRESTACAO HAB', amount: -52555, fitId: null },
      {
        date: '2026-11-07',
        description: 'CRED PIX CHAVE Fulano ***.111.222***',
        amount: 52600,
        fitId: null,
      },
    ]);
    expect(res.ledgerBalance).toEqual({ amount: 682, date: '2026-11-10' });
  });

  it('parses Nubank Conta PDF grouped by Total de saídas/entradas keeping full Pix descriptions', () => {
    const nubank = [
      'Saldo inicial R$ 1.000,00',
      '07 NOV 2026 Total de saídas - 534,25',
      'Transferência enviada pelo Pix',
      'FULANO DE TAL - •••.123.456-•• - CAIXA ECONOMICA 526,00',
      'Compra no débito Padaria Pão Quente 8,25',
      '08 NOV 2026 Total de entradas + 200,00',
      'Transferência recebida pelo Pix - MARIA SOUZA 200,00',
      'Saldo final R$ 665,75',
    ].join('\n');

    const res = parseBrazilianPdfStatement(nubank, 2026);
    expect(res.entries).toEqual([
      {
        date: '2026-11-07',
        description:
          'Transferência enviada pelo Pix - FULANO DE TAL - •••.123.456-•• - CAIXA ECONOMICA',
        amount: -52600,
        fitId: null,
      },
      {
        date: '2026-11-07',
        description: 'Compra no débito Padaria Pão Quente',
        amount: -825,
        fitId: null,
      },
      {
        date: '2026-11-08',
        description: 'Transferência recebida pelo Pix - MARIA SOUZA',
        amount: 20000,
        fitId: null,
      },
    ]);
    expect(res.entries.some((e) => /total de/i.test(e.description))).toBe(false);
    expect(res.ledgerBalance).toEqual({ amount: 66575, date: '2026-11-08' });
  });

  it('ignores unknown layouts cleanly returning empty array so AI fallback can trigger', () => {
    const res = parseBrazilianPdfStatement('Documento sem formato tabular conhecido.', 2026);
    expect(res.entries).toEqual([]);
  });

  it('parses BRL amounts with exact integer cents and infers debit sign when unsigned', () => {
    const sample = [
      '10/12/2026 Pagamento boleto internet 120,50',
      '11/12/2026 Compra farmacia 19,99',
      '12/12/2026 Pix recebido venda +11.239,28',
      '13/12/2026 Saldo final 1.155,61',
    ].join('\n');

    const res = parseBrazilianPdfStatement(sample, 2026);
    expect(res.entries).toEqual([
      { date: '2026-12-10', description: 'Pagamento boleto internet', amount: -12050, fitId: null },
      { date: '2026-12-11', description: 'Compra farmacia', amount: -1999, fitId: null },
      { date: '2026-12-12', description: 'Pix recebido venda', amount: 1123928, fitId: null },
    ]);
    expect(res.ledgerBalance).toEqual({ amount: 115561, date: '2026-12-13' });
  });
});
