import { describe, expect, it } from 'vitest';
import {
  buildPrefetchToolArgs,
  extractPrefetchParams,
  formatPrefetchContext,
  mergeSimulationMessages,
} from './prefetch';

describe('assistant prefetch parameter extraction (20.1)', () => {
  it('extracts named Portuguese months, YYYY-MM, MM/YYYY and relative periods', () => {
    expect(extractPrefetchParams('Quanto gastei em novembro?', '2026-12-20')).toMatchObject({
      fromMonth: '2026-11',
      toMonth: '2026-11',
      kind: 'expense',
    });

    // Mês futuro sem pista futura assume ano anterior.
    expect(
      extractPrefetchParams('Como foram meus gastos em novembro?', '2026-03-15'),
    ).toMatchObject({
      fromMonth: '2025-11',
      toMonth: '2025-11',
      kind: 'expense',
    });

    expect(extractPrefetchParams('Receitas de 02/2026', '2026-12-20')).toMatchObject({
      fromMonth: '2026-02',
      toMonth: '2026-02',
      kind: 'income',
    });

    expect(extractPrefetchParams('Gastos em 2026-07', '2026-12-20')).toMatchObject({
      fromMonth: '2026-07',
      toMonth: '2026-07',
      kind: 'expense',
    });

    expect(extractPrefetchParams('Despesas do mês passado', '2026-12-20')).toMatchObject({
      fromMonth: '2026-11',
      toMonth: '2026-11',
      kind: 'expense',
    });

    expect(extractPrefetchParams('Gastos dos últimos 3 meses', '2026-12-20')).toMatchObject({
      fromMonth: '2026-10',
      toMonth: '2026-12',
      kind: 'expense',
    });
  });

  it('extracts simulation deltas for installments, monthly deltas and one-time expenses', () => {
    const installmentArgs = buildPrefetchToolArgs(
      'simulate_scenario',
      'E se eu comprar um sofá de R$ 2.400 em 10x?',
      '2026-12-20',
    );
    expect(installmentArgs).toMatchObject({
      months: 10,
      monthlyExpenseDeltaCents: 24000,
      monthlyIncomeDeltaCents: 0,
      oneTimeExpenseCents: 0,
    });

    const savingArgs = buildPrefetchToolArgs(
      'simulate_scenario',
      'E se eu economizar R$ 300 por mês?',
      '2026-12-20',
    );
    expect(savingArgs).toMatchObject({
      monthlyIncomeDeltaCents: 30000,
      monthlyExpenseDeltaCents: 0,
      oneTimeExpenseCents: 0,
    });

    const oneTimeArgs = buildPrefetchToolArgs(
      'simulate_scenario',
      'E se eu fizer um gasto único de R$ 1.500?',
      '2026-12-20',
    );
    expect(oneTimeArgs).toMatchObject({
      oneTimeExpenseCents: 150000,
      monthlyExpenseDeltaCents: 0,
      monthlyIncomeDeltaCents: 0,
    });

    const installParams = extractPrefetchParams(
      'E se eu comprar um sofá de R$ 2.400 em 10x?',
      '2026-12-20',
    );
    expect(installParams.installmentPurchase).toEqual({
      totalCents: 240000,
      installments: 10,
      installmentCents: 24000,
    });

    const amortParams = extractPrefetchParams(
      'E se eu amortizar R$ 1.000 no imóvel?',
      '2026-12-20',
    );
    expect(amortParams.debtAmortization).toEqual({
      extraAmountCents: 100000,
      debtQuery: 'imovel',
    });

    // Perguntas incompletas retornam hint para acompanhamento multi-turno.
    expect(
      extractPrefetchParams('E se eu parcelar um celular em 10x?', '2026-12-20')
        .pendingSimulationHint,
    ).toMatchObject({ mode: 'installment', installments: 10, subject: 'celular' });
    expect(
      extractPrefetchParams('E se eu amortizar no imóvel?', '2026-12-20').pendingSimulationHint,
    ).toMatchObject({ mode: 'amortize', debtQuery: 'imovel' });
    expect(
      extractPrefetchParams('E se eu economizar por mês?', '2026-12-20').pendingSimulationHint,
    ).toMatchObject({ mode: 'monthly_saving' });

    // Merge multi-turno.
    expect(
      mergeSimulationMessages('E se eu parcelar um celular em 10x?', '3000', '2026-12-20'),
    ).toBe('simular compra de R$ 3000,00 em 10x');
    expect(
      mergeSimulationMessages('E se eu parcelar um celular em 10x?', '300 por mês', '2026-12-20'),
    ).toBe('simular 10x de R$ 300,00');
    expect(
      mergeSimulationMessages('E se eu comprar um sofá de R$ 2.400?', 'em 10x', '2026-12-20'),
    ).toBe('simular compra de R$ 2400,00 em 10x');
    expect(mergeSimulationMessages('E se eu amortizar no imóvel?', '1000', '2026-12-20')).toBe(
      'simular amortizar R$ 1000,00 no imovel',
    );
  });

  it('formats context as structured lines and truncates only at line boundaries', () => {
    const ctx = formatPrefetchContext(
      [
        {
          name: 'get_category_spending',
          label: 'Gastos por categoria',
          data: {
            from: '2026-11',
            to: '2026-11',
            kind: 'expense',
            total: 'R$ 500,00',
            items: [
              { category: 'Alimentação', amount: 'R$ 300,00' },
              { category: 'Transporte', amount: 'R$ 200,00' },
            ],
          },
        },
      ],
      105,
    );
    expect(ctx).toContain('[Gastos por categoria]');
    expect(ctx).toContain('Alimentação: R$ 300,00');
    expect(ctx).not.toContain('Transporte');
    expect(ctx.length).toBeLessThanOrEqual(105);
    expect(ctx).not.toContain('{');
  });
});
