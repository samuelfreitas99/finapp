import { addDays, addMonths, type ISODate, type YearMonth } from '../dates';
import { normalizeText } from '../import';
import type { Cents } from '../money';

export interface InsightTransactionInput {
  id: string;
  date: ISODate;
  type: 'income' | 'expense';
  amount: Cents;
  description: string;
  categoryId: string | null;
  categoryName?: string | null;
}

export interface ExistingRecurrenceHint {
  id: string;
  description: string;
  type: 'income' | 'expense' | 'transfer';
}

export interface DetectedRecurringPattern {
  key: string;
  description: string;
  type: 'income' | 'expense';
  categoryId: string | null;
  frequency: 'monthly' | 'weekly' | 'yearly';
  approxDay: number;
  averageAmount: Cents;
  minAmount: Cents;
  maxAmount: Cents;
  isVariable: boolean;
  lastAmount: Cents;
  lastDate: ISODate;
  nextEstimatedDate: ISODate;
  occurrences: number;
  alreadyRegistered: boolean;
  /** Sempre true: é um padrão detectado, não um lançamento confirmado. */
  estimated: true;
}

export interface CategorySpike {
  categoryId: string;
  categoryName: string;
  currentAmount: Cents;
  averagePrevious: Cents;
  deltaAmount: Cents;
  increasePct: number;
}

export interface RecurringIncrease {
  description: string;
  previousAverage: Cents;
  lastAmount: Cents;
  deltaAmount: Cents;
  increasePct: number;
}

export interface ExpenseOutlier {
  id: string;
  date: ISODate;
  description: string;
  categoryName: string;
  amount: Cents;
  categoryAverage: Cents;
}

export interface BehaviorAnalysis {
  categorySpikes: CategorySpike[];
  recurringIncreases: RecurringIncrease[];
  outliers: ExpenseOutlier[];
  incomeCommitmentPct: number | null;
  subscriptionsTotal: Cents;
}

export interface ScenarioBaseMonth {
  month: YearMonth;
  income: Cents;
  expense: Cents;
  openingBalance: Cents;
  closingBalance: Cents;
}

export interface ScenarioInput {
  label: string;
  monthlyExpenseDelta?: Cents;
  monthlyIncomeDelta?: Cents;
  oneTimeExpense?: Cents;
  oneTimeMonth?: YearMonth;
}

export interface ScenarioMonthResult extends ScenarioBaseMonth {
  estimated: true;
}

export interface ScenarioSimulation {
  label: string;
  months: ScenarioMonthResult[];
  lowestBalance: Cents;
  endBalance: Cents;
  baseEndBalance: Cents;
  deltaEndBalance: Cents;
  negativeMonths: YearMonth[];
  monthlySavingsCapacity: Cents;
  estimated: true;
}

function patternKey(description: string): string {
  const norm = normalizeText(description)
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b\d+\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return norm.slice(0, 60);
}

/**
 * Reconhece padrões recorrentes (mesmo com valor variável: salário, comissões, energia,
 * água, internet, assinaturas) sem criar nenhum lançamento real.
 */
export function detectRecurringPatterns(
  txs: readonly InsightTransactionInput[],
  existingRecurrences: readonly ExistingRecurrenceHint[] = [],
): DetectedRecurringPattern[] {
  const groups = new Map<string, InsightTransactionInput[]>();
  for (const tx of txs) {
    const k = patternKey(tx.description);
    if (k.length < 3) continue;
    const key = `${tx.type}:${k}`;
    groups.set(key, [...(groups.get(key) ?? []), tx]);
  }

  const existingKeys = existingRecurrences
    .filter((r) => r.type === 'income' || r.type === 'expense')
    .map((r) => ({ type: r.type, key: patternKey(r.description) }));

  const patterns: DetectedRecurringPattern[] = [];
  for (const [key, items] of groups) {
    const sorted = [...items].sort((a, b) => a.date.localeCompare(b.date));
    const months = new Set(sorted.map((i) => i.date.slice(0, 7)));
    if (sorted.length < 2) continue;

    // Estima frequência pela mediana dos intervalos em dias.
    const gaps: number[] = [];
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1];
      const cur = sorted[i];
      if (!prev || !cur) continue;
      const diffMs = Date.parse(`${cur.date}T12:00:00Z`) - Date.parse(`${prev.date}T12:00:00Z`);
      gaps.push(Math.round(diffMs / 86_400_000));
    }
    const sortedGaps = [...gaps].sort((a, b) => a - b);
    const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] ?? 30;

    let frequency: DetectedRecurringPattern['frequency'];
    if (medianGap >= 5 && medianGap <= 10 && sorted.length >= 3) {
      frequency = 'weekly';
    } else if (medianGap >= 20 && medianGap <= 42 && months.size >= 2) {
      frequency = 'monthly';
    } else if (medianGap >= 330 && medianGap <= 400 && sorted.length >= 2) {
      frequency = 'yearly';
    } else {
      continue;
    }

    const amounts = sorted.map((i) => i.amount);
    const avg = Math.round(amounts.reduce((s, v) => s + v, 0) / amounts.length);
    const min = Math.min(...amounts);
    const max = Math.max(...amounts);
    const isVariable = avg > 0 && (max - min) / avg > 0.05;
    const latest = sorted[sorted.length - 1];
    if (!latest) continue;

    const days = sorted.map((i) => Number(i.date.slice(8, 10)));
    const approxDay = Math.round(days.reduce((s, d) => s + d, 0) / days.length);
    const nextEstimatedDate =
      frequency === 'weekly'
        ? addDays(latest.date, 7)
        : frequency === 'monthly'
          ? addMonths(latest.date, 1)
          : addMonths(latest.date, 12);

    const normDesc = patternKey(latest.description);
    const alreadyRegistered = existingKeys.some(
      (e) =>
        e.type === latest.type &&
        e.key.length >= 3 &&
        (e.key.includes(normDesc) || normDesc.includes(e.key)),
    );

    patterns.push({
      key,
      description: latest.description,
      type: latest.type,
      categoryId: latest.categoryId,
      frequency,
      approxDay,
      averageAmount: avg,
      minAmount: min,
      maxAmount: max,
      isVariable,
      lastAmount: latest.amount,
      lastDate: latest.date,
      nextEstimatedDate,
      occurrences: sorted.length,
      alreadyRegistered,
      estimated: true,
    });
  }

  return patterns.sort((a, b) => b.averageAmount - a.averageAmount);
}

/**
 * Analisa comportamento financeiro usando apenas regras determinísticas:
 * aumentos por categoria, reajustes em recorrências, gastos fora do padrão e comprometimento da renda.
 */
export function analyzeFinancialBehavior(params: {
  monthlyByCategory: Map<YearMonth, Map<string, Cents>>;
  previousMonths: readonly YearMonth[];
  currentMonth: YearMonth;
  categoryNames: Map<string, string>;
  currentIncome: Cents;
  currentExpense: Cents;
  recurringPatterns: readonly DetectedRecurringPattern[];
  recentExpenses: readonly InsightTransactionInput[];
}): BehaviorAnalysis {
  const {
    monthlyByCategory,
    previousMonths,
    currentMonth,
    categoryNames,
    currentIncome,
    currentExpense,
    recurringPatterns,
    recentExpenses,
  } = params;

  const curMap = monthlyByCategory.get(currentMonth) ?? new Map<string, Cents>();
  const categorySpikes: CategorySpike[] = [];
  for (const [catId, currentAmount] of curMap) {
    const prevValues = previousMonths
      .map((m) => monthlyByCategory.get(m)?.get(catId) ?? 0)
      .filter((v) => v > 0);
    if (prevValues.length === 0) continue;
    const avgPrev = Math.round(prevValues.reduce((s, v) => s + v, 0) / prevValues.length);
    const delta = currentAmount - avgPrev;
    const pct = avgPrev > 0 ? Math.round((delta / avgPrev) * 100) : 0;
    if (pct >= 25 && delta >= 5000) {
      categorySpikes.push({
        categoryId: catId,
        categoryName: categoryNames.get(catId) ?? 'Categoria',
        currentAmount,
        averagePrevious: avgPrev,
        deltaAmount: delta,
        increasePct: pct,
      });
    }
  }
  categorySpikes.sort((a, b) => b.deltaAmount - a.deltaAmount);

  const recurringIncreases: RecurringIncrease[] = [];
  for (const p of recurringPatterns) {
    if (p.type !== 'expense' || p.occurrences < 2) continue;
    // Compara último valor contra a média dos anteriores.
    const prevTotal = p.averageAmount * p.occurrences - p.lastAmount;
    const prevAvg = Math.round(prevTotal / (p.occurrences - 1));
    if (prevAvg <= 0) continue;
    const delta = p.lastAmount - prevAvg;
    const pct = Math.round((delta / prevAvg) * 100);
    if (pct >= 10 && delta >= 500) {
      recurringIncreases.push({
        description: p.description,
        previousAverage: prevAvg,
        lastAmount: p.lastAmount,
        deltaAmount: delta,
        increasePct: pct,
      });
    }
  }
  recurringIncreases.sort((a, b) => b.deltaAmount - a.deltaAmount);

  const byCatExpenses = new Map<string, InsightTransactionInput[]>();
  for (const tx of recentExpenses) {
    if (tx.type !== 'expense' || !tx.categoryId) continue;
    byCatExpenses.set(tx.categoryId, [...(byCatExpenses.get(tx.categoryId) ?? []), tx]);
  }
  const outliers: ExpenseOutlier[] = [];
  for (const [catId, list] of byCatExpenses) {
    if (list.length < 3) continue;
    const avg = Math.round(list.reduce((s, t) => s + t.amount, 0) / list.length);
    for (const tx of list) {
      if (tx.date.slice(0, 7) !== currentMonth) continue;
      if (tx.amount >= 10000 && tx.amount > avg * 2) {
        outliers.push({
          id: tx.id,
          date: tx.date,
          description: tx.description,
          categoryName: tx.categoryName ?? categoryNames.get(catId) ?? 'Categoria',
          amount: tx.amount,
          categoryAverage: avg,
        });
      }
    }
  }
  outliers.sort((a, b) => b.amount - a.amount);

  const incomeCommitmentPct =
    currentIncome > 0 ? Math.round((currentExpense / currentIncome) * 100) : null;
  const subscriptionsTotal = recurringPatterns
    .filter((p) => p.type === 'expense' && p.frequency === 'monthly')
    .reduce((s, p) => s + p.averageAmount, 0);

  return {
    categorySpikes,
    recurringIncreases,
    outliers: outliers.slice(0, 5),
    incomeCommitmentPct,
    subscriptionsTotal,
  };
}

/** Simula cenários financeiros alternativos sobre a projeção base (sem gravar nada). */
export function simulateScenario(
  baseMonths: readonly ScenarioBaseMonth[],
  input: ScenarioInput,
): ScenarioSimulation {
  const mExp = input.monthlyExpenseDelta ?? 0;
  const mInc = input.monthlyIncomeDelta ?? 0;
  const oneTime = input.oneTimeExpense ?? 0;
  const oneTimeMonth = input.oneTimeMonth ?? baseMonths[0]?.month;

  let running = baseMonths[0]?.openingBalance ?? 0;
  const months: ScenarioMonthResult[] = baseMonths.map((bm) => {
    const extraExp = mExp + (bm.month === oneTimeMonth ? oneTime : 0);
    const income = Math.max(0, bm.income + mInc);
    const expense = Math.max(0, bm.expense + extraExp);
    const openingBalance = running;
    const closingBalance = openingBalance + income - expense;
    running = closingBalance;
    return { month: bm.month, income, expense, openingBalance, closingBalance, estimated: true };
  });

  const baseEndBalance = baseMonths.at(-1)?.closingBalance ?? 0;
  const endBalance = months.at(-1)?.closingBalance ?? 0;
  const lowestBalance = months.length ? Math.min(...months.map((m) => m.closingBalance)) : 0;
  const negativeMonths = months.filter((m) => m.closingBalance < 0).map((m) => m.month);
  const avgNet = months.length
    ? Math.round(months.reduce((s, m) => s + (m.income - m.expense), 0) / months.length)
    : 0;

  return {
    label: input.label,
    months,
    lowestBalance,
    endBalance,
    baseEndBalance,
    deltaEndBalance: endBalance - baseEndBalance,
    negativeMonths,
    monthlySavingsCapacity: avgNet,
    estimated: true,
  };
}

export interface BudgetSuggestion {
  categoryId: string;
  categoryName: string;
  averageSpent: Cents;
  suggestedAmount: Cents;
  monthsCount: number;
}

/**
 * Sugere limites mensais determinísticos para categorias de despesa sem orçamento ainda:
 * considera categorias com gasto em pelo menos 2 meses da janela, adiciona margem de 5%
 * e arredonda para cima no múltiplo de R$ 10 (1000 centavos).
 */
export function suggestBudgets(params: {
  monthlyByCategory: Map<YearMonth, Map<string, Cents>>;
  months: readonly YearMonth[];
  categoryNames: Map<string, string>;
  existingCategoryIds: ReadonlySet<string>;
}): BudgetSuggestion[] {
  const { monthlyByCategory, months, categoryNames, existingCategoryIds } = params;
  const collected = new Map<string, Cents[]>();

  for (const month of months) {
    const map = monthlyByCategory.get(month);
    if (!map) continue;
    for (const [categoryId, amount] of map) {
      if (categoryId === 'none' || existingCategoryIds.has(categoryId)) continue;
      if (!categoryNames.has(categoryId) || amount <= 0) continue;
      collected.set(categoryId, [...(collected.get(categoryId) ?? []), amount]);
    }
  }

  const out: BudgetSuggestion[] = [];
  for (const [categoryId, amounts] of collected) {
    if (amounts.length < 2) continue;
    const sum = amounts.reduce((s, v) => s + v, 0);
    const averageSpent = Math.round(sum / amounts.length);
    const suggestedAmount = Math.max(1000, Math.ceil((averageSpent * 1.05) / 1000) * 1000);
    out.push({
      categoryId,
      categoryName: categoryNames.get(categoryId) ?? 'Categoria',
      averageSpent,
      suggestedAmount,
      monthsCount: amounts.length,
    });
  }

  return out.sort((a, b) => b.averageSpent - a.averageSpent);
}
