import { assertCents, type Cents } from '../money';
import { compareDates, type ISODate } from '../dates';

/**
 * Saldos de conta a partir dos lançamentos.
 * @see RN 1 (Saldos)
 */

export type LedgerType = 'income' | 'expense' | 'transfer_in' | 'transfer_out' | 'adjustment';
export type LedgerStatus = 'planned' | 'settled';

export interface LedgerEntry {
  type: LedgerType;
  status: LedgerStatus;
  /** Positivo; só `adjustment` tem sinal (a diferença, positiva ou negativa). */
  amount: Cents;
  date: ISODate;
}

/** Efeito do lançamento no saldo da conta. */
export function signedAmount(type: LedgerType, amount: Cents): Cents {
  assertCents(amount, 'valor');
  if (type === 'adjustment') {
    if (amount === 0) throw new RangeError('ajuste não pode ser zero');
    return amount;
  }
  if (amount <= 0) throw new RangeError('valor deve ser > 0');
  return type === 'income' || type === 'transfer_in' ? amount : -amount;
}

export interface AccountBalance {
  /** `saldo_inicial + Σ efetivados com data <= hoje`. */
  current: Cents;
  /** `saldo_inicial + Σ efetivados e previstos com data <= forecastDate`. */
  forecast: Cents;
}

/**
 * Saldo atual (até `today`, inclusive, só efetivados) e previsto em `forecastDate`
 * (efetivados e previstos até essa data, inclusive os previstos já vencidos).
 * @see RN 1 (Saldos)
 */
export function accountBalance(
  initialBalance: Cents,
  entries: Iterable<LedgerEntry>,
  today: ISODate,
  forecastDate: ISODate = today,
): AccountBalance {
  assertCents(initialBalance, 'saldo inicial');
  let current = initialBalance;
  let forecast = initialBalance;
  for (const e of entries) {
    const delta = signedAmount(e.type, e.amount);
    if (e.status === 'settled' && compareDates(e.date, today) <= 0) current += delta;
    if (compareDates(e.date, forecastDate) <= 0) forecast += delta;
  }
  assertCents(current, 'saldo atual');
  assertCents(forecast, 'saldo previsto');
  return { current, forecast };
}

/**
 * Valor do ajuste para o saldo efetivado chegar ao saldo real informado
 * (`null` se já bate).
 * @see RN 1 (Ajuste de saldo)
 */
export function adjustmentAmount(currentBalance: Cents, realBalance: Cents): Cents | null {
  assertCents(currentBalance, 'saldo atual');
  assertCents(realBalance, 'saldo real');
  const diff = realBalance - currentBalance;
  return diff === 0 ? null : diff;
}

export interface MonthFlow {
  /** Receitas efetivadas e previstas do período. */
  income: { settled: Cents; planned: Cents };
  /** Despesas efetivadas e previstas do período. */
  expense: { settled: Cents; planned: Cents };
}

/**
 * Receitas x despesas de um período. Transferências e ajustes ficam de fora: não são
 * ganho nem gasto (RN 1).
 */
export function monthFlow(
  entries: Iterable<Pick<LedgerEntry, 'type' | 'status' | 'amount'>>,
): MonthFlow {
  const flow: MonthFlow = {
    income: { settled: 0, planned: 0 },
    expense: { settled: 0, planned: 0 },
  };
  for (const e of entries) {
    if (e.type !== 'income' && e.type !== 'expense') continue;
    if (e.amount <= 0) throw new RangeError('valor deve ser > 0');
    assertCents(e.amount, 'valor');
    flow[e.type][e.status] += e.amount;
  }
  return flow;
}

export interface AccountPocketSummary {
  /** Soma dos saldos das caixinhas (filhas ativas) desta conta; 0 para caixinhas ou contas sem filhas. */
  reservedBalance: Cents;
  /** Saldo próprio + saldo das caixinhas (`balance + reservedBalance`). */
  totalBalance: Cents;
}

/**
 * Calcula `reservedBalance` e `totalBalance` de contas-mãe com caixinhas (13.1, ADR-023).
 * O total do espaço continua somando só o `balance` próprio de cada conta para nunca contar em dobro.
 */
export function aggregateAccountBalances(
  accounts: readonly {
    id: string;
    parentAccountId: string | null;
    balance: Cents;
    archived?: boolean;
  }[],
): Map<string, AccountPocketSummary> {
  const reservedByParent = new Map<string, Cents>();
  for (const a of accounts) {
    if (a.parentAccountId && !a.archived) {
      reservedByParent.set(
        a.parentAccountId,
        (reservedByParent.get(a.parentAccountId) ?? 0) + a.balance,
      );
    }
  }
  const out = new Map<string, AccountPocketSummary>();
  for (const a of accounts) {
    const reservedBalance = reservedByParent.get(a.id) ?? 0;
    out.set(a.id, {
      reservedBalance,
      totalBalance: a.balance + reservedBalance,
    });
  }
  return out;
}

export interface AvailableReservedSplit {
  /** Soma das contas incluídas nos totais (`available + reserved`). */
  total: Cents;
  /** Saldo livre em contas incluídas nos totais que NÃO são reserva. */
  available: Cents;
  /** Saldo em caixinhas, poupança, investimentos ou contas marcadas como reserva. */
  reserved: Cents;
}

/**
 * Separa o saldo total das contas incluídas nos totais entre Disponível e Guardado.
 * Contas com `includeInTotals === false` ficam de fora.
 */
export function splitAvailableAndReserved(
  accounts: readonly {
    balance: Cents;
    includeInTotals: boolean;
    isReserve: boolean;
  }[],
): AvailableReservedSplit {
  let available = 0;
  let reserved = 0;
  for (const a of accounts) {
    if (!a.includeInTotals) continue;
    assertCents(a.balance, 'saldo da conta');
    if (a.isReserve) reserved += a.balance;
    else available += a.balance;
  }
  return {
    total: available + reserved,
    available,
    reserved,
  };
}
