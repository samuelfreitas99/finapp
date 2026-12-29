import type { ISODate } from '../dates';
import { isPastDue } from '../holidays';
import type { Cents } from '../money';

/**
 * Diagnóstico "Colocar em dia" (12.6): reúne contas desatualizadas, faturas fechadas sem
 * pagamento, previstos vencidos por mês, valores estimados pendentes e cartões sem conta
 * de pagamento. Função pura; a API apenas coleta os dados do espaço.
 */

export interface CatchUpAccountInput {
  id: string;
  name: string;
  type: string;
  balance: Cents;
  initialDate: ISODate;
  lastReconciledAt: ISODate | null;
  lastActivityDate: ISODate | null;
  lastImportedDate?: ISODate | null;
  lastImportedAt?: ISODate | null;
  /** Quantidade de lançamentos efetivados na conta (usada para sugerir ordem: passagem antes da principal). */
  activityCount: number;
  includeInTotals: boolean;
}

export interface CatchUpInvoiceInput {
  cardId: string;
  cardName: string;
  referenceMonth: string;
  closingDate: ISODate;
  dueDate: ISODate;
  status: 'closed' | 'overdue' | 'partial';
  total: Cents;
  paid: Cents;
  remaining: Cents;
  paymentAccountId: string | null;
  importedItemsCount?: number;
  lastImportedAt?: ISODate | null;
}

export interface CatchUpPlannedInput {
  id: string;
  date: ISODate;
  type: 'income' | 'expense' | 'transfer_in' | 'transfer_out';
  amount: Cents;
  description: string;
  accountId: string;
  accountName: string;
  estimated: boolean;
  recurrenceId: string | null;
  debtInstallmentId: string | null;
}

export interface CatchUpCardMissingAccount {
  cardId: string;
  cardName: string;
}

export interface CatchUpInput {
  today: ISODate;
  staleThresholdDays?: number;
  accounts: readonly CatchUpAccountInput[];
  unpaidInvoices: readonly CatchUpInvoiceInput[];
  cardsWithoutPaymentAccount: readonly CatchUpCardMissingAccount[];
  overduePlanned: readonly CatchUpPlannedInput[];
  variableEntries: readonly CatchUpPlannedInput[];
}

export interface CatchUpAccountStatus {
  id: string;
  name: string;
  type: string;
  balance: Cents;
  lastUpdatedAt: ISODate;
  lastReconciledAt: ISODate | null;
  lastImportedDate: ISODate | null;
  lastImportedAt: ISODate | null;
  daysStale: number;
  stale: boolean;
}

export interface CatchUpOverdueMonth {
  month: string;
  items: CatchUpPlannedInput[];
  totalExpense: Cents;
  totalIncome: Cents;
}

export interface CatchUpInvoiceStatus extends CatchUpInvoiceInput {
  importedItemsCount: number;
  lastImportedAt: ISODate | null;
}

export interface CatchUpSummary {
  today: ISODate;
  /** Menor número de dias desde a última atualização entre contas ativas (quanto tempo o app ficou parado). */
  appStaleDays: number;
  /** Maior número de dias sem atualização entre as contas ativas. */
  maxAccountStaleDays: number;
  /** Contas ativas ordenadas na ordem sugerida de importação (passagem/menor volume → principal). */
  accounts: CatchUpAccountStatus[];
  unpaidInvoices: CatchUpInvoiceStatus[];
  cardsWithoutPaymentAccount: CatchUpCardMissingAccount[];
  overdueByMonth: CatchUpOverdueMonth[];
  overdueCount: number;
  variableEntries: CatchUpPlannedInput[];
  /** Total de pendências acionáveis (faturas + vencidos + variáveis futuros + contas paradas + cartões sem conta). */
  totalPending: number;
  needsCatchUp: boolean;
  estimatedMinutes: number;
}

const DAY_MS = 86_400_000;

function daysBetween(from: ISODate, to: ISODate): number {
  const diff = Math.floor(
    (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS,
  );
  return Math.max(0, diff);
}

function maxIsoDate(...dates: (ISODate | null | undefined)[]): ISODate {
  let best = '';
  for (const d of dates) {
    if (d && d > best) best = d;
  }
  return best;
}

export function catchUpStatus(input: CatchUpInput): CatchUpSummary {
  const threshold = input.staleThresholdDays ?? 15;

  // Ordena contas na ordem recomendada: contas de passagem / menor volume primeiro, principal por último.
  const orderedAccounts: CatchUpAccountStatus[] = [...input.accounts]
    .sort((a, b) => {
      if (a.activityCount !== b.activityCount) return a.activityCount - b.activityCount;
      return a.name.localeCompare(b.name, 'pt-BR');
    })
    .map((a) => {
      const lastUpdatedAt = maxIsoDate(a.lastReconciledAt, a.lastActivityDate, a.initialDate);
      const daysStale = daysBetween(lastUpdatedAt, input.today);
      return {
        id: a.id,
        name: a.name,
        type: a.type,
        balance: a.balance,
        lastUpdatedAt,
        lastReconciledAt: a.lastReconciledAt,
        lastImportedDate: a.lastImportedDate ?? null,
        lastImportedAt: a.lastImportedAt ?? null,
        daysStale,
        stale: daysStale >= threshold,
      };
    });

  const appStaleDays =
    orderedAccounts.length > 0 ? Math.min(...orderedAccounts.map((a) => a.daysStale)) : 0;
  const maxAccountStaleDays =
    orderedAccounts.length > 0 ? Math.max(...orderedAccounts.map((a) => a.daysStale)) : 0;

  const unpaidInvoices: CatchUpInvoiceStatus[] = [...input.unpaidInvoices]
    .filter((inv) => inv.remaining > 0)
    .map((inv) => ({
      ...inv,
      importedItemsCount: inv.importedItemsCount ?? 0,
      lastImportedAt: inv.lastImportedAt ?? null,
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));

  const overdue = input.overduePlanned
    .filter((p) => isPastDue(p.date, input.today))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byMonth = new Map<string, CatchUpOverdueMonth>();
  for (const item of overdue) {
    const month = item.date.slice(0, 7);
    let bucket = byMonth.get(month);
    if (!bucket) {
      bucket = { month, items: [], totalExpense: 0, totalIncome: 0 };
      byMonth.set(month, bucket);
    }
    bucket.items.push(item);
    if (item.type === 'income' || item.type === 'transfer_in') bucket.totalIncome += item.amount;
    else bucket.totalExpense += item.amount;
  }
  const overdueByMonth = [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));

  const variableEntries = [...input.variableEntries].sort((a, b) => a.date.localeCompare(b.date));
  const overdueIds = new Set(overdue.map((o) => o.id));
  const extraVariableCount = variableEntries.filter((v) => !overdueIds.has(v.id)).length;
  const staleAccountsCount = orderedAccounts.filter((a) => a.stale).length;

  const totalPending =
    unpaidInvoices.length +
    overdue.length +
    extraVariableCount +
    input.cardsWithoutPaymentAccount.length +
    (appStaleDays >= threshold ? staleAccountsCount : 0);

  const needsCatchUp =
    unpaidInvoices.length > 0 ||
    overdue.length > 0 ||
    input.cardsWithoutPaymentAccount.length > 0 ||
    appStaleDays >= threshold;

  const estimatedMinutes = needsCatchUp
    ? Math.max(3, Math.min(25, Math.ceil(totalPending * 0.5) + staleAccountsCount * 2))
    : 0;

  return {
    today: input.today,
    appStaleDays,
    maxAccountStaleDays,
    accounts: orderedAccounts,
    unpaidInvoices,
    cardsWithoutPaymentAccount: [...input.cardsWithoutPaymentAccount],
    overdueByMonth,
    overdueCount: overdue.length,
    variableEntries,
    totalPending,
    needsCatchUp,
    estimatedMinutes,
  };
}
