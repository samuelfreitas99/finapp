import { assertCents, type Cents } from '../money';
import {
  addDays,
  addMonths,
  addYearMonths,
  diffYearMonths,
  yearMonthOf,
  type ISODate,
  type YearMonth,
} from '../dates';
import { isPastDue } from '../holidays';

/**
 * Projeção do fluxo de caixa mês a mês.
 * @see RN 7
 */

/**
 * Tipo do lançamento previsto. Valores positivos; o tipo define o sinal. Exceção:
 * `invoice` pode ser negativo (estornos maiores que as compras), virando crédito.
 * - `income`: receitas previstas (recorrências, avulsas, parcelas a receber)
 * - `fixed_expense`: despesas fixas em conta (recorrências)
 * - `invoice`: total da fatura, no mês do vencimento
 * - `debt`: parcela de dívida paga por conta
 * - `other_expense`: demais despesas previstas em conta
 */
export type ProjectionKind = 'income' | 'fixed_expense' | 'invoice' | 'debt' | 'other_expense';

export interface ProjectionEntry {
  date: ISODate;
  amount: Cents;
  kind: ProjectionKind;
}

export interface TransferLegLike {
  accountId: string | null;
  type: 'transfer_in' | 'transfer_out';
  date: ISODate;
  amount: Cents;
}

/**
 * Classifica uma transferência prevista (`transfer_out`/`transfer_in`) frente às contas
 * incluídas nos totais (RN 7):
 * - incluída → fora: saída (`other_expense`)
 * - fora → incluída: entrada (`income`)
 * - ambas incluídas, ambas fora ou par incompleto: `null` (não altera o saldo total).
 */
export function classifyPlannedTransfer(
  legs: readonly TransferLegLike[],
  includedAccountIds: ReadonlySet<string>,
): ProjectionEntry | null {
  const outLeg = legs.find((l) => l.type === 'transfer_out');
  const inLeg = legs.find((l) => l.type === 'transfer_in');
  if (!outLeg || !inLeg || !outLeg.accountId || !inLeg.accountId) return null;
  const outIncluded = includedAccountIds.has(outLeg.accountId);
  const inIncluded = includedAccountIds.has(inLeg.accountId);
  if (outIncluded === inIncluded) return null;
  return outIncluded
    ? { date: outLeg.date, amount: outLeg.amount, kind: 'other_expense' }
    : { date: inLeg.date, amount: inLeg.amount, kind: 'income' };
}

export interface ProjectionMonth {
  month: YearMonth;
  openingBalance: Cents;
  income: Cents;
  fixedExpenses: Cents;
  invoices: Cents;
  debts: Cents;
  otherExpenses: Cents;
  /** Faturas + dívidas + fixas. */
  committed: Cents;
  /** Receitas − comprometido. */
  free: Cents;
  /** Parcela das saídas do 1º mês que já está vencida e não confirmada (0 nos demais). */
  overdue: Cents;
  closingBalance: Cents;
  negative: boolean;
}

export interface ProjectionInput {
  /** Saldo atual somado das contas incluídas nos totais. */
  startingBalance: Cents;
  /** Primeiro mês (normalmente o mês corrente). */
  startMonth: YearMonth;
  /** Data de referência para identificar saídas já vencidas (`overdue` no 1º mês). */
  today?: ISODate;
  /** Quantidade de meses (1–36). Padrão 12. */
  months?: number;
  /** Só lançamentos **previstos** (os efetivados já estão no saldo atual). */
  entries: readonly ProjectionEntry[];
}

/**
 * Projeção mês a mês: `saldo_final = saldo_inicial + receitas − despesas`, encadeando
 * os meses. Despesas previstas já vencidas (antes do primeiro mês) entram no primeiro
 * mês, porque ainda vão sair da conta; receitas vencidas não confirmadas ficam de fora
 * (conservador). O campo `overdue` no 1º mês destaca quanto das saídas já venceu.
 * @see RN 7
 */
export function projectCashFlow({
  startingBalance,
  startMonth,
  today,
  months = 12,
  entries,
}: ProjectionInput): ProjectionMonth[] {
  assertCents(startingBalance, 'saldo inicial');
  if (!Number.isInteger(months) || months < 1 || months > 36) {
    throw new RangeError(`months deve estar entre 1 e 36: ${months}`);
  }
  const buckets = Array.from({ length: months }, () => ({
    income: 0,
    fixedExpenses: 0,
    invoices: 0,
    debts: 0,
    otherExpenses: 0,
    overdue: 0,
  }));
  for (const e of entries) {
    assertCents(e.amount, 'valor');
    if (e.amount < 0 && e.kind !== 'invoice') {
      throw new RangeError('valores da projeção devem ser positivos (exceto fatura com crédito)');
    }
    const origIdx = diffYearMonths(startMonth, yearMonthOf(e.date));
    if (origIdx >= months) continue;
    let idx = origIdx;
    if (origIdx < 0) {
      if (e.kind === 'income') continue;
      idx = 0;
    }
    const b = buckets[idx] as (typeof buckets)[number];
    if (
      idx === 0 &&
      e.kind !== 'income' &&
      e.amount > 0 &&
      (today ? isPastDue(e.date, today) : origIdx < 0)
    ) {
      b.overdue += e.amount;
    }
    switch (e.kind) {
      case 'income':
        b.income += e.amount;
        break;
      case 'fixed_expense':
        b.fixedExpenses += e.amount;
        break;
      case 'invoice':
        b.invoices += e.amount;
        break;
      case 'debt':
        b.debts += e.amount;
        break;
      case 'other_expense':
        b.otherExpenses += e.amount;
        break;
    }
  }
  let balance = startingBalance;
  return buckets.map((b, i) => {
    const committed = b.invoices + b.debts + b.fixedExpenses;
    const closingBalance = balance + b.income - committed - b.otherExpenses;
    const month: ProjectionMonth = {
      month: addYearMonths(startMonth, i),
      openingBalance: balance,
      ...b,
      committed,
      free: b.income - committed,
      closingBalance,
      negative: closingBalance < 0,
    };
    balance = closingBalance;
    return month;
  });
}

export interface CoverageAccountInput {
  id: string;
  name: string;
  balance: Cents;
  passThrough?: boolean;
  /** Conta-mãe quando é caixinha (caixinhas não são sugeridas como origem padrão). */
  parentAccountId?: string | null;
}

export interface CoveragePlannedItem {
  accountId: string;
  date: ISODate;
  /** Com sinal: negativo = débito/fatura/saída, positivo = receita/transferência de entrada. */
  amount: Cents;
  description: string;
}

export interface CoverageGap {
  accountId: string;
  accountName: string;
  passThrough: boolean;
  date: ISODate;
  description: string;
  debitAmount: Cents;
  /** Quanto falta na conta para cobrir o débito sem ficar negativa. */
  shortfall: Cents;
  currentBalance: Cents;
  suggestedSourceAccountId: string | null;
  suggestedSourceAccountName: string | null;
}

/**
 * Cobertura de débitos (13.3): para cada conta, encontra o primeiro débito previsto
 * dentro de `horizonDays` que deixaria o saldo negativo e calcula quanto falta.
 * Transferências/receitas previstas na mesma data entram antes dos débitos; receitas
 * vencidas não confirmadas são ignoradas (conservador, RN 7).
 */
export function coverageGaps(
  accounts: readonly CoverageAccountInput[],
  planned: readonly CoveragePlannedItem[],
  { today, horizonDays = 10 }: { today: ISODate; horizonDays?: number },
): CoverageGap[] {
  const limitDate = addDays(today, horizonDays);
  const byAccount = new Map<string, CoveragePlannedItem[]>();
  for (const item of planned) {
    if (item.date > limitDate || item.amount === 0) continue;
    // Receita/entrada vencida não confirmada não garante cobertura.
    if (item.amount > 0 && item.date < today) continue;
    const list = byAccount.get(item.accountId) ?? [];
    list.push(item);
    byAccount.set(item.accountId, list);
  }

  const pickSource = (targetId: string, shortfall: Cents) => {
    const eligible = accounts.filter(
      (a) => a.id !== targetId && !a.parentAccountId && !a.passThrough && a.balance > 0,
    );
    const pool = eligible.length
      ? eligible
      : accounts.filter((a) => a.id !== targetId && !a.parentAccountId && a.balance > 0);
    if (pool.length === 0) return null;
    const covering = pool
      .filter((a) => a.balance >= shortfall)
      .sort((a, b) => b.balance - a.balance);
    if (covering[0]) return covering[0];
    return [...pool].sort((a, b) => b.balance - a.balance)[0] ?? null;
  };

  const gaps: CoverageGap[] = [];
  for (const acc of accounts) {
    const items = byAccount.get(acc.id);
    if (!items || items.length === 0) continue;
    // Cronológico; no mesmo dia, entradas antes de saídas.
    items.sort((a, b) => {
      const d = a.date.localeCompare(b.date);
      if (d !== 0) return d;
      return b.amount - a.amount;
    });
    let running = acc.balance;
    for (const item of items) {
      running += item.amount;
      if (item.amount < 0 && running < 0) {
        const shortfall = -running;
        const source = pickSource(acc.id, shortfall);
        gaps.push({
          accountId: acc.id,
          accountName: acc.name,
          passThrough: Boolean(acc.passThrough),
          date: item.date,
          description: item.description,
          debitAmount: -item.amount,
          shortfall,
          currentBalance: acc.balance,
          suggestedSourceAccountId: source?.id ?? null,
          suggestedSourceAccountName: source?.name ?? null,
        });
        break;
      }
    }
  }

  gaps.sort((a, b) => {
    if (a.passThrough !== b.passThrough) return a.passThrough ? -1 : 1;
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    return b.shortfall - a.shortfall;
  });
  return gaps;
}

export interface LowestBalancePoint {
  date: ISODate;
  balance: Cents;
}

/**
 * Menor saldo previsto nos próximos `horizonDays` dias (padrão 60, 14.1).
 * Saídas vencidas entram hoje; receitas vencidas não confirmadas ficam de fora (RN 7).
 */
export function lowestProjectedBalance(
  startingBalance: Cents,
  entries: readonly ProjectionEntry[],
  { today, horizonDays = 60 }: { today: ISODate; horizonDays?: number },
): LowestBalancePoint {
  const endDate = addDays(today, horizonDays);
  const byDate = new Map<ISODate, Cents>();
  for (const e of entries) {
    if (e.date > endDate) continue;
    if (e.kind === 'income') {
      if (e.date < today) continue;
      byDate.set(e.date, (byDate.get(e.date) ?? 0) + e.amount);
    } else {
      const effectiveDate = e.date < today ? today : e.date;
      byDate.set(effectiveDate, (byDate.get(effectiveDate) ?? 0) - e.amount);
    }
  }
  const dates = [...byDate.keys()].sort();
  let running = startingBalance;
  let lowest: LowestBalancePoint = { date: today, balance: startingBalance };
  // Se houver movimento em `today`, o saldo ao fim de `today` pode ser menor que `startingBalance`.
  if (dates[0] === today) {
    running += byDate.get(today) ?? 0;
    if (running < lowest.balance) lowest = { date: today, balance: running };
  }
  for (const d of dates) {
    if (d === today) continue;
    running += byDate.get(d) ?? 0;
    if (running < lowest.balance) lowest = { date: d, balance: running };
  }
  return lowest;
}

/**
 * Média mensal das compras à vista no cartão nos últimos meses com movimento (máx. 3; 14.3).
 * Valores em centavos inteiros; retorna 0 quando não há histórico.
 */
export function averageSpotCardSpend(monthlyTotals: readonly Cents[]): Cents {
  const positives = monthlyTotals.filter((v) => v > 0);
  if (positives.length === 0) return 0;
  const sum = positives.reduce((s, v) => s + v, 0);
  return Math.round(sum / positives.length);
}

export interface PropertyWorstCaseDebt {
  debtId: string;
  debtName: string;
  completionDate: ISODate;
  completionDeadline: ISODate;
  /** Último valor mensal estimado da fase que termina na entrega (ex.: juros de obra). */
  preCompletionMonthlyAmount: Cents;
  /** Dia de vencimento típico da fase que termina na entrega (1–31). */
  preCompletionDueDay: number;
  /** IDs de transações previstas pertencentes a fases que começam após a entrega (ex.: financiamento). */
  postCompletionTxIds: readonly string[];
}

/**
 * Ajusta entradas previstas para o cenário de pior caso do imóvel (prazo máximo do contrato, 14.3):
 * - adia em `Δ meses` as parcelas das fases pós-entrega (financiamento);
 * - estende a fase pré-entrega (juros de obra) da entrega prevista até o prazo do contrato.
 */
export function applyPropertyWorstCase<
  T extends { id: string; date: ISODate; amount: Cents; transactionId: string | null },
>(
  entries: readonly T[],
  properties: readonly PropertyWorstCaseDebt[],
  until: ISODate,
  buildExtra: (spec: {
    debtId: string;
    debtName: string;
    date: ISODate;
    amount: Cents;
    month: YearMonth;
  }) => T,
): T[] {
  if (properties.length === 0) return [...entries];
  const shiftByTxId = new Map<string, number>();
  for (const p of properties) {
    const delta = diffYearMonths(yearMonthOf(p.completionDate), yearMonthOf(p.completionDeadline));
    if (delta <= 0) continue;
    for (const txId of p.postCompletionTxIds) shiftByTxId.set(txId, delta);
  }

  const out: T[] = [];
  for (const e of entries) {
    const shift = e.transactionId ? shiftByTxId.get(e.transactionId) : undefined;
    if (shift) {
      const shiftedDate = addMonths(e.date, shift);
      if (shiftedDate <= until) out.push({ ...e, date: shiftedDate });
    } else {
      out.push(e);
    }
  }

  for (const p of properties) {
    const startYm = yearMonthOf(p.completionDate);
    const endYm = yearMonthOf(p.completionDeadline);
    const delta = diffYearMonths(startYm, endYm);
    if (delta <= 0 || p.preCompletionMonthlyAmount <= 0) continue;
    for (let k = 1; k <= delta; k++) {
      const ym = addYearMonths(startYm, k);
      const day = String(Math.min(28, Math.max(1, p.preCompletionDueDay))).padStart(2, '0');
      const date: ISODate = `${ym}-${day}`;
      if (date > until) break;
      out.push(
        buildExtra({
          debtId: p.debtId,
          debtName: p.debtName,
          date,
          amount: p.preCompletionMonthlyAmount,
          month: ym,
        }),
      );
    }
  }
  return out;
}
