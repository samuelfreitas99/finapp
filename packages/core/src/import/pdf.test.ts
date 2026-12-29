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

  it('ignores unknown layouts cleanly returning empty array so AI fallback can trigger', () => {
    const res = parseBrazilianPdfStatement('Documento sem formato tabular conhecido.', 2026);
    expect(res.entries).toEqual([]);
  });
});
