export type MonthCloseStepId = 'invoices' | 'accounts' | 'cleanup' | 'review';
export type MonthCloseStepStatus = 'done' | 'attention';

export interface MonthCloseStep {
  id: MonthCloseStepId;
  title: string;
  status: MonthCloseStepStatus;
  summary: string;
  actionLabel: string;
  actionHref: string;
}

export interface MonthCloseInput {
  month: string;
  unpaidClosedInvoicesCount: number;
  staleAccountsCount: number;
  uncategorizedCount: number;
  unlinkedReimbursementsCount: number;
  openThirdPartyGroupsCount: number;
  exceededBudgetsCount: number;
}

export interface MonthCloseEvaluation {
  steps: MonthCloseStep[];
  completedCount: number;
  totalCount: number;
  readyToClose: boolean;
}

/**
 * Avalia o ritual rápido de Fechamento do Mês em 4 passos (22.2 #5).
 */
export function evaluateMonthClose(input: MonthCloseInput): MonthCloseEvaluation {
  const invoicesDone = input.unpaidClosedInvoicesCount === 0;
  const accountsDone = input.staleAccountsCount === 0;
  const cleanupTotal =
    input.uncategorizedCount + input.unlinkedReimbursementsCount + input.openThirdPartyGroupsCount;
  const cleanupDone = cleanupTotal === 0;
  const reviewDone = input.exceededBudgetsCount === 0;

  const cleanupParts: string[] = [];
  if (input.uncategorizedCount > 0) {
    cleanupParts.push(`${input.uncategorizedCount} sem categoria`);
  }
  if (input.unlinkedReimbursementsCount > 0) {
    cleanupParts.push(
      `${input.unlinkedReimbursementsCount} ${
        input.unlinkedReimbursementsCount === 1 ? 'reembolso sem vínculo' : 'reembolsos sem vínculo'
      }`,
    );
  }
  if (input.openThirdPartyGroupsCount > 0) {
    cleanupParts.push(
      `${input.openThirdPartyGroupsCount} ${
        input.openThirdPartyGroupsCount === 1
          ? 'pessoa com terceiro em aberto'
          : 'pessoas com terceiros em aberto'
      }`,
    );
  }

  const cleanupHref =
    input.uncategorizedCount > 0 || input.unlinkedReimbursementsCount > 0
      ? '/faxina'
      : input.openThirdPartyGroupsCount > 0
        ? '/terceiros'
        : '/faxina';

  const steps: MonthCloseStep[] = [
    {
      id: 'invoices',
      title: 'Faturas fechadas e vencidas',
      status: invoicesDone ? 'done' : 'attention',
      summary: invoicesDone
        ? 'Nenhuma fatura fechada ou vencida em aberto.'
        : `${input.unpaidClosedInvoicesCount} ${
            input.unpaidClosedInvoicesCount === 1
              ? 'fatura aguardando pagamento'
              : 'faturas aguardando pagamento'
          }.`,
      actionLabel: invoicesDone ? 'Ver cartões' : 'Pagar faturas',
      actionHref: '/cartoes',
    },
    {
      id: 'accounts',
      title: 'Saldo real vs. app',
      status: accountsDone ? 'done' : 'attention',
      summary: accountsDone
        ? 'Todas as contas ativas foram conferidas recentemente.'
        : `${input.staleAccountsCount} ${
            input.staleAccountsCount === 1
              ? 'conta sem conferência recente'
              : 'contas sem conferência recente'
          }.`,
      actionLabel: accountsDone ? 'Ver contas' : 'Conferir saldos',
      actionHref: '/em-dia?passo=6',
    },
    {
      id: 'cleanup',
      title: 'Categorias, reembolsos e terceiros',
      status: cleanupDone ? 'done' : 'attention',
      summary: cleanupDone
        ? 'Tudo categorizado e conciliado sem pendências.'
        : cleanupParts.join(' · '),
      actionLabel: cleanupDone
        ? 'Ver faxina'
        : input.uncategorizedCount > 0 || input.unlinkedReimbursementsCount > 0
          ? 'Fazer faxina'
          : 'Ver terceiros',
      actionHref: cleanupHref,
    },
    {
      id: 'review',
      title: 'Orçamentos e resultado do mês',
      status: reviewDone ? 'done' : 'attention',
      summary: reviewDone
        ? 'Todos os orçamentos ficaram dentro do limite no mês.'
        : `${input.exceededBudgetsCount} ${
            input.exceededBudgetsCount === 1
              ? 'orçamento passou do limite'
              : 'orçamentos passaram do limite'
          }.`,
      actionLabel: reviewDone ? 'Ver relatório' : 'Ver orçamentos',
      actionHref: reviewDone ? '/relatorios' : '/orcamentos',
    },
  ];

  const completedCount = steps.filter((s) => s.status === 'done').length;
  return {
    steps,
    completedCount,
    totalCount: steps.length,
    readyToClose: completedCount === steps.length,
  };
}
