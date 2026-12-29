import { describe, expect, it } from 'vitest';
import { analyzeFinancialBehavior, detectRecurringPatterns, simulateScenario } from './index';

describe('insights core (15.5)', () => {
  it('detects recurring patterns even with variable amounts and flags registered ones', () => {
    const patterns = detectRecurringPatterns(
      [
        {
          id: '1',
          date: '2026-09-10',
          type: 'expense',
          amount: 14000,
          description: 'ENEL ENERGIA 09/2026',
          categoryId: 'cat-casa',
        },
        {
          id: '2',
          date: '2026-10-11',
          type: 'expense',
          amount: 16500,
          description: 'ENEL ENERGIA 10/2026',
          categoryId: 'cat-casa',
        },
        {
          id: '3',
          date: '2026-11-10',
          type: 'expense',
          amount: 19500,
          description: 'ENEL ENERGIA 11/2026',
          categoryId: 'cat-casa',
        },
        {
          id: '4',
          date: '2026-10-05',
          type: 'income',
          amount: 400000,
          description: 'SALARIO EMPRESA X',
          categoryId: 'cat-sal',
        },
        {
          id: '5',
          date: '2026-11-05',
          type: 'income',
          amount: 430000,
          description: 'SALARIO EMPRESA X',
          categoryId: 'cat-sal',
        },
      ],
      [{ id: 'r1', description: 'Salário Empresa X', type: 'income' }],
    );

    const enel = patterns.find((p) => p.description.includes('ENEL'));
    expect(enel).toBeDefined();
    expect(enel?.frequency).toBe('monthly');
    expect(enel?.isVariable).toBe(true);
    expect(enel?.alreadyRegistered).toBe(false);
    expect(enel?.estimated).toBe(true);

    const sal = patterns.find((p) => p.description.includes('SALARIO'));
    expect(sal?.alreadyRegistered).toBe(true);
  });

  it('analyzes category spikes, recurring increases, outliers and income commitment', () => {
    const patterns = detectRecurringPatterns([
      {
        id: '1',
        date: '2026-09-10',
        type: 'expense',
        amount: 10000,
        description: 'INTERNET FIBRA',
        categoryId: 'cat-casa',
      },
      {
        id: '2',
        date: '2026-10-10',
        type: 'expense',
        amount: 10000,
        description: 'INTERNET FIBRA',
        categoryId: 'cat-casa',
      },
      {
        id: '3',
        date: '2026-11-10',
        type: 'expense',
        amount: 13000,
        description: 'INTERNET FIBRA',
        categoryId: 'cat-casa',
      },
    ]);

    const analysis = analyzeFinancialBehavior({
      monthlyByCategory: new Map([
        ['2026-09', new Map([['cat-food', 20000]])],
        ['2026-10', new Map([['cat-food', 20000]])],
        ['2026-11', new Map([['cat-food', 35000]])],
      ]),
      previousMonths: ['2026-09', '2026-10'],
      currentMonth: '2026-11',
      categoryNames: new Map([['cat-food', 'Alimentação']]),
      currentIncome: 400000,
      currentExpense: 300000,
      recurringPatterns: patterns,
      recentExpenses: [
        {
          id: 'e1',
          date: '2026-10-01',
          type: 'expense',
          amount: 5000,
          description: 'Jantar',
          categoryId: 'cat-food',
        },
        {
          id: 'e2',
          date: '2026-10-15',
          type: 'expense',
          amount: 5000,
          description: 'Almoço',
          categoryId: 'cat-food',
        },
        {
          id: 'e3',
          date: '2026-11-20',
          type: 'expense',
          amount: 25000,
          description: 'Churrascaria',
          categoryId: 'cat-food',
        },
      ],
    });

    expect(analysis.incomeCommitmentPct).toBe(75);
    expect(analysis.categorySpikes).toHaveLength(1);
    expect(analysis.categorySpikes[0]?.increasePct).toBe(75);
    expect(analysis.recurringIncreases).toHaveLength(1);
    expect(analysis.outliers).toHaveLength(1);
    expect(analysis.outliers[0]?.description).toBe('Churrascaria');
  });

  it('simulates scenarios with estimated flag and negative month detection', () => {
    const sim = simulateScenario(
      [
        {
          month: '2026-12',
          income: 500000,
          expense: 450000,
          openingBalance: 100000,
          closingBalance: 150000,
        },
        {
          month: '2027-01',
          income: 500000,
          expense: 450000,
          openingBalance: 150000,
          closingBalance: 200000,
        },
      ],
      { label: 'Nova parcela', monthlyExpenseDelta: 150000 },
    );

    expect(sim.estimated).toBe(true);
    expect(sim.baseEndBalance).toBe(200000);
    expect(sim.endBalance).toBe(-100000);
    expect(sim.deltaEndBalance).toBe(-300000);
    expect(sim.negativeMonths).toEqual(['2027-01']);
  });
});
