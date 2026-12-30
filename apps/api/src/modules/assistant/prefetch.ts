import { addYearMonths, normalizeText, yearMonthOf, type ISODate } from '@finapp/core';

export interface PendingSimulationHint {
  mode: 'installment' | 'amortize' | 'monthly_saving' | 'monthly_expense' | 'one_time' | 'generic';
  installments: number | null;
  debtQuery: string | null;
  subject: string | null;
}

export interface PrefetchParams {
  fromMonth: string;
  toMonth: string;
  kind: 'expense' | 'income';
  projectionMonths: number;
  installmentPurchase: {
    totalCents: number;
    installments: number;
    installmentCents: number;
  } | null;
  debtAmortization: {
    extraAmountCents: number;
    debtQuery: string | null;
  } | null;
  pendingSimulationHint: PendingSimulationHint | null;
  simulation: {
    months: number;
    monthlyExpenseDeltaCents: number;
    monthlyIncomeDeltaCents: number;
    oneTimeExpenseCents: number;
  };
}

const MONTH_NAME_MAP: ReadonlyArray<{ re: RegExp; month: number }> = [
  { re: /\b(?:janeiro|jan)\b/, month: 1 },
  { re: /\b(?:fevereiro|fev)\b/, month: 2 },
  { re: /\b(?:marco|mar)\b/, month: 3 },
  { re: /\b(?:abril|abr)\b/, month: 4 },
  { re: /\b(?:maio|mai)\b/, month: 5 },
  { re: /\b(?:junho|jun)\b/, month: 6 },
  { re: /\b(?:julho|jul)\b/, month: 7 },
  { re: /\b(?:agosto|ago)\b/, month: 8 },
  { re: /\b(?:setembro|set)\b/, month: 9 },
  { re: /\b(?:outubro|out)\b/, month: 10 },
  { re: /\b(?:novembro|nov)\b/, month: 11 },
  { re: /\b(?:dezembro|dez)\b/, month: 12 },
];

function parsePtAmountCents(raw: string): number {
  const cleaned = raw.replace(/[^\d.,]/g, '').trim();
  if (!cleaned) return 0;
  let intPart: string;
  let fracPart = '00';
  if (cleaned.includes(',') && cleaned.includes('.')) {
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    if (lastComma > lastDot) {
      intPart = cleaned.slice(0, lastComma).replace(/\./g, '');
      fracPart = cleaned.slice(lastComma + 1);
    } else {
      intPart = cleaned.slice(0, lastDot).replace(/,/g, '');
      fracPart = cleaned.slice(lastDot + 1);
    }
  } else if (cleaned.includes(',')) {
    const idx = cleaned.lastIndexOf(',');
    intPart = cleaned.slice(0, idx);
    fracPart = cleaned.slice(idx + 1);
  } else if (cleaned.includes('.')) {
    const parts = cleaned.split('.');
    const tail = parts[parts.length - 1] ?? '';
    if (parts.length === 2 && tail.length <= 2) {
      intPart = parts[0] ?? '0';
      fracPart = tail;
    } else {
      intPart = cleaned.replace(/\./g, '');
    }
  } else {
    intPart = cleaned;
  }
  const intDigits = intPart.replace(/\D/g, '');
  const fracDigits = fracPart.replace(/\D/g, '').padEnd(2, '0').slice(0, 2);
  const intNum = Number(intDigits || '0');
  const fracNum = Number(fracDigits || '0');
  if (!Number.isSafeInteger(intNum) || !Number.isSafeInteger(fracNum)) return 0;
  return intNum * 100 + fracNum;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function extractFirstAmountCents(norm: string): number {
  const withPrefix = /r\$\s*(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/.exec(norm);
  if (withPrefix?.[1]) return parsePtAmountCents(withPrefix[1]);
  const withWord =
    /(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais|real|conto|pila)\b/.exec(
      norm,
    );
  if (withWord?.[1]) return parsePtAmountCents(withWord[1]);
  const standalone =
    /\b(?:de|por|em|gastar|comprar|pagar|economizar|cortar|reduzir|poupar|ganhar|receber|amortizar|aporte)\s+(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?!\s*(?:x|vezes|mes|meses|ano|anos|%))\b/.exec(
      norm,
    );
  if (standalone?.[1]) return parsePtAmountCents(standalone[1]);
  return 0;
}

/**
 * Extrai de forma determinística período, natureza (`expense`/`income`) e deltas de simulação
 * a partir da pergunta do usuário antes de pré-buscar dados para o LLM.
 */
export function extractPrefetchParams(message: string, today: ISODate): PrefetchParams {
  const currentYm = yearMonthOf(today);
  const currentYear = Number(currentYm.slice(0, 4));
  const currentMonth = Number(currentYm.slice(5, 7));
  const norm = normalizeText(message);

  let fromMonth = currentYm;
  let toMonth = currentYm;

  const isoYmMatch = /\b(20\d{2})-(0[1-9]|1[0-2])\b/.exec(norm);
  const slashYmMatch = /\b(0?[1-9]|1[0-2])\/(20\d{2})\b/.exec(norm);
  const lastNMonthsMatch = /\bultimos?\s+(\d{1,2})\s+mes(?:es)?\b/.exec(norm);
  const nextNMonthsMatch = /\bproximos?\s+(\d{1,2})\s+mes(?:es)?\b/.exec(norm);

  if (isoYmMatch?.[1] && isoYmMatch[2]) {
    fromMonth = `${isoYmMatch[1]}-${isoYmMatch[2]}`;
    toMonth = fromMonth;
  } else if (slashYmMatch?.[1] && slashYmMatch[2]) {
    fromMonth = `${slashYmMatch[2]}-${pad2(Number(slashYmMatch[1]))}`;
    toMonth = fromMonth;
  } else if (lastNMonthsMatch?.[1]) {
    const n = clamp(Number(lastNMonthsMatch[1]), 2, 12);
    fromMonth = addYearMonths(currentYm, -(n - 1));
    toMonth = currentYm;
  } else if (/\b(?:mes passado|mes anterior|no anterior)\b/.test(norm)) {
    fromMonth = addYearMonths(currentYm, -1);
    toMonth = fromMonth;
  } else if (/\b(?:proximo mes|mes que vem)\b/.test(norm)) {
    fromMonth = addYearMonths(currentYm, 1);
    toMonth = fromMonth;
  } else {
    const namedHit = MONTH_NAME_MAP.find((m) => m.re.test(norm));
    if (namedHit) {
      const explicitYear = /\b(?:de\s+)?(20\d{2})\b/.exec(norm)?.[1];
      let year = explicitYear ? Number(explicitYear) : currentYear;
      if (!explicitYear) {
        const hasFutureCue = /\b(?:proximo|previst|projetad|vai|vou|planej|futur)\b/.test(norm);
        if (namedHit.month > currentMonth && !hasFutureCue) {
          year = currentYear - 1;
        }
      }
      fromMonth = `${year}-${pad2(namedHit.month)}`;
      toMonth = fromMonth;
    }
  }

  const incomeHits =
    /\b(?:receit\w*|receb\w*|ganh\w*|salari\w*|entrad\w*|rend\w*|faturament\w*)\b/.test(norm);
  const expenseHits = /\b(?:gast\w*|despes\w*|pagu\w*|compr\w*|cust\w*|saiu|saida\w*)\b/.test(norm);
  const kind: 'expense' | 'income' = incomeHits && !expenseHits ? 'income' : 'expense';

  const projectionMonths = nextNMonthsMatch?.[1] ? clamp(Number(nextNMonthsMatch[1]), 1, 12) : 6;

  // Extração conservadora de deltas para simulação "E se..."
  let simMonths = nextNMonthsMatch?.[1] ? clamp(Number(nextNMonthsMatch[1]), 1, 12) : 6;
  let monthlyExpenseDeltaCents = 0;
  let monthlyIncomeDeltaCents = 0;
  let oneTimeExpenseCents = 0;
  let installmentPurchase: PrefetchParams['installmentPurchase'] = null;
  let debtAmortization: PrefetchParams['debtAmortization'] = null;
  let pendingSimulationHint: PendingSimulationHint | null = null;

  const isAmortize =
    /\b(amortiz\w*|abat\w*\s+(?:o\s+|a\s+|no\s+|na\s+)?(?:sald|divid|financ|imovel|apart|parcel)|adiant\w*\s+parcel|quitar\s+parte)\b/.test(
      norm,
    );
  const timesOfAmount =
    /\b(\d{1,2})\s*(?:x|vezes)\s+de\s+(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)/.exec(
      norm,
    );
  const amountInTimes =
    /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:reais\s+)?em\s+(\d{1,2})\s*(?:x|vezes)\b/.exec(
      norm,
    );
  const onlyTimes = /\b(?:em\s+|de\s+)?(\d{1,2})\s*(?:x|vezes)\b/.exec(norm);
  const isInstallmentVerb = /\b(parcel\w*|divid\w*)\b/.test(norm);
  const targetDebtMatch =
    /\b(?:no|na|do|da)\s+(?:meu\s+|minha\s+)?(imovel|apartamento|apto|casa|financiamento|carro|veiculo|moto|emprestimo|[a-z0-9]{3,}(?:\s+[a-z0-9]{3,})?)/.exec(
      norm,
    );
  const subjectMatch =
    /\b(?:comprar|parcelar|financiar|trocar|adquirir)\s+(?:um[a]?\s+)?([a-z0-9]+(?:\s+[a-z0-9]+){0,2}?)(?=\s+(?:de|em|por|no|na|com|a\s+vista|parcelad)\b|\s*\d|[?!.,]|$)/.exec(
      norm,
    );
  const subject = subjectMatch?.[1]?.trim() || null;

  if (isAmortize) {
    const extraAmt = extractFirstAmountCents(norm);
    const debtQuery = targetDebtMatch?.[1]?.trim() ?? null;
    if (extraAmt > 0) {
      debtAmortization = { extraAmountCents: extraAmt, debtQuery };
      oneTimeExpenseCents = extraAmt;
    } else {
      pendingSimulationHint = {
        mode: 'amortize',
        installments: null,
        debtQuery,
        subject: null,
      };
    }
  } else if (timesOfAmount?.[1] && timesOfAmount[2]) {
    const n = clamp(Number(timesOfAmount[1]), 1, 24);
    const installmentCents = parsePtAmountCents(timesOfAmount[2]);
    if (installmentCents > 0) {
      monthlyExpenseDeltaCents = installmentCents;
      simMonths = clamp(n, 6, 12);
      installmentPurchase = {
        totalCents: installmentCents * n,
        installments: n,
        installmentCents,
      };
    }
  } else if (amountInTimes?.[1] && amountInTimes[2]) {
    const totalCents = parsePtAmountCents(amountInTimes[1]);
    const n = clamp(Number(amountInTimes[2]), 1, 24);
    if (totalCents > 0 && n > 0) {
      const installmentCents = Math.round(totalCents / n);
      monthlyExpenseDeltaCents = installmentCents;
      simMonths = clamp(n, 6, 12);
      installmentPurchase = {
        totalCents,
        installments: n,
        installmentCents,
      };
    }
  } else {
    const amt = extractFirstAmountCents(norm);
    const isMonthly = /\b(?:por mes|mensal|ao mes|\/mes|todo mes|todos os meses)\b/.test(norm);
    const isSavingSim = /\b(?:economizar|cortar|reduzir|poupar|guardar)\b/.test(norm);
    const isIncomeSim = /\b(?:ganhar|receber|aumento|salario|renda|extra)\b/.test(norm);
    if (amt > 0) {
      if (isMonthly) {
        if (isIncomeSim || isSavingSim) {
          monthlyIncomeDeltaCents = amt;
        } else {
          monthlyExpenseDeltaCents = amt;
        }
      } else if (isInstallmentVerb && onlyTimes?.[1]) {
        const n = clamp(Number(onlyTimes[1]), 1, 24);
        const installmentCents = Math.round(amt / n);
        monthlyExpenseDeltaCents = installmentCents;
        simMonths = clamp(n, 6, 12);
        installmentPurchase = {
          totalCents: amt,
          installments: n,
          installmentCents,
        };
      } else if (
        /\b(?:comprar|gastar|pagar|amortizar|aporte|unico|unica|viagem|reforma|trocar|parcelar)\b/.test(
          norm,
        )
      ) {
        oneTimeExpenseCents = amt;
      }
    } else {
      // Usuário descreveu a simulação mas ainda não informou o valor (multi-turno).
      if (onlyTimes?.[1] || isInstallmentVerb) {
        pendingSimulationHint = {
          mode: 'installment',
          installments: onlyTimes?.[1] ? clamp(Number(onlyTimes[1]), 1, 24) : null,
          debtQuery: null,
          subject,
        };
      } else if (isSavingSim) {
        pendingSimulationHint = {
          mode: 'monthly_saving',
          installments: null,
          debtQuery: null,
          subject: null,
        };
      } else if (isMonthly) {
        pendingSimulationHint = {
          mode: 'monthly_expense',
          installments: null,
          debtQuery: null,
          subject: null,
        };
      } else if (/\b(?:comprar|gastar|pagar|viagem|reforma|trocar)\b/.test(norm)) {
        pendingSimulationHint = {
          mode: 'one_time',
          installments: null,
          debtQuery: null,
          subject,
        };
      } else {
        pendingSimulationHint = {
          mode: 'generic',
          installments: null,
          debtQuery: null,
          subject: null,
        };
      }
    }
  }

  return {
    fromMonth,
    toMonth,
    kind,
    projectionMonths,
    installmentPurchase,
    debtAmortization,
    pendingSimulationHint,
    simulation: {
      months: simMonths,
      monthlyExpenseDeltaCents,
      monthlyIncomeDeltaCents,
      oneTimeExpenseCents,
    },
  };
}

/**
 * Mescla uma mensagem curta de continuação (ex.: `"3000"`, `"300 por mês"`, `"em 10x"`)
 * com a pergunta anterior de simulação para que o fluxo multi-turno funcione sem LLM.
 */
export function mergeSimulationMessages(
  previousUserMessage: string,
  currentMessage: string,
  today: ISODate,
): string {
  const prev = extractPrefetchParams(previousUserMessage, today);
  const curNorm = normalizeText(currentMessage).trim();

  // Extrai número simples se o usuário digitou apenas "3000" ou "R$ 3.000,00".
  const bareAmountMatch =
    /^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:\s*(?:reais|real))?$/.exec(
      curNorm,
    );
  const leadingAmountMatch =
    /^(?:r\$\s*)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?!\s*(?:x|vezes|%))\b/.exec(
      curNorm,
    );
  const curAmountCents = bareAmountMatch?.[1]
    ? parsePtAmountCents(bareAmountMatch[1])
    : extractFirstAmountCents(curNorm) ||
      (leadingAmountMatch?.[1] ? parsePtAmountCents(leadingAmountMatch[1]) : 0);
  const isPerInstallment = /\b(cada|por mes|mensal|ao mes|\/mes|parcela|prestacao)\b/.test(curNorm);
  const curTimesMatch = /\b(?:em\s+)?(\d{1,2})\s*(?:x|vezes)\b/.exec(curNorm);
  const curTimes = curTimesMatch?.[1] ? clamp(Number(curTimesMatch[1]), 1, 24) : null;

  // Caso 1: turno anterior pediu parcelamento sem valor (ex.: "parcelar celular em 10x"),
  // turno atual trouxe o valor ("3000" ou "300 por mês").
  if (prev.pendingSimulationHint?.mode === 'installment' && curAmountCents > 0) {
    const n = curTimes ?? prev.pendingSimulationHint.installments;
    const reais = (curAmountCents / 100).toFixed(2).replace('.', ',');
    if (n) {
      return isPerInstallment
        ? `simular ${n}x de R$ ${reais}`
        : `simular compra de R$ ${reais} em ${n}x`;
    }
    return `simular compra de R$ ${reais}`;
  }

  // Caso 2: turno anterior tinha compra/gasto único com valor (ex.: "sofá de R$ 2.400"),
  // turno atual trouxe só as parcelas ("em 10x" / "10x").
  if (
    prev.simulation.oneTimeExpenseCents > 0 &&
    !prev.installmentPurchase &&
    !prev.debtAmortization &&
    curTimes
  ) {
    const reais = (prev.simulation.oneTimeExpenseCents / 100).toFixed(2).replace('.', ',');
    return `simular compra de R$ ${reais} em ${curTimes}x`;
  }

  // Caso 3: turno anterior pediu amortização sem valor ("amortizar no imóvel"),
  // turno atual trouxe o valor ("1000" ou "R$ 2.000").
  if (prev.pendingSimulationHint?.mode === 'amortize' && curAmountCents > 0) {
    const reais = (curAmountCents / 100).toFixed(2).replace('.', ',');
    const target = prev.pendingSimulationHint.debtQuery
      ? ` no ${prev.pendingSimulationHint.debtQuery}`
      : '';
    return `simular amortizar R$ ${reais}${target}`;
  }

  // Caso 4: turno anterior pediu economia mensal sem valor.
  if (prev.pendingSimulationHint?.mode === 'monthly_saving' && curAmountCents > 0) {
    const reais = (curAmountCents / 100).toFixed(2).replace('.', ',');
    return `simular economizar R$ ${reais} por mês`;
  }

  // Caso 5: turno anterior pediu gasto mensal sem valor.
  if (prev.pendingSimulationHint?.mode === 'monthly_expense' && curAmountCents > 0) {
    const reais = (curAmountCents / 100).toFixed(2).replace('.', ',');
    return `simular gastar R$ ${reais} por mês`;
  }

  // Caso 6: turno anterior pediu gasto único/genérico sem valor.
  if (
    (prev.pendingSimulationHint?.mode === 'one_time' ||
      prev.pendingSimulationHint?.mode === 'generic') &&
    curAmountCents > 0
  ) {
    const reais = (curAmountCents / 100).toFixed(2).replace('.', ',');
    if (curTimes) {
      return isPerInstallment
        ? `simular ${curTimes}x de R$ ${reais}`
        : `simular compra de R$ ${reais} em ${curTimes}x`;
    }
    return isPerInstallment
      ? `simular gastar R$ ${reais} por mês`
      : `simular gasto único de R$ ${reais}`;
  }

  // Caso 7: se a mensagem atual já contém tudo ou não é complemento, concatena para preservação.
  return currentMessage;
}

/** Constrói argumentos coerentes para cada ferramenta pré-buscada antes da resposta do LLM. */
export function buildPrefetchToolArgs(
  toolName: string,
  message: string,
  today: ISODate,
): Record<string, unknown> {
  const p = extractPrefetchParams(message, today);
  switch (toolName) {
    case 'get_dashboard_summary':
      return { month: p.toMonth };
    case 'get_category_spending':
      return { from: p.fromMonth, to: p.toMonth, kind: p.kind };
    case 'get_top_expenses': {
      const from = `${p.fromMonth}-01`;
      const [y, m] = p.toMonth.split('-').map(Number);
      const lastDay = y && m ? new Date(Date.UTC(y, m, 0)).getUTCDate() : 28;
      const to = `${p.toMonth}-${pad2(lastDay)}`;
      return { from, to, limit: 8 };
    }
    case 'get_projection':
      return { months: p.projectionMonths, includeCardAverage: true };
    case 'simulate_scenario':
      return {
        label: message.slice(0, 60).trim() || 'Simulação',
        months: p.simulation.months,
        monthlyExpenseDeltaCents: p.simulation.monthlyExpenseDeltaCents,
        monthlyIncomeDeltaCents: p.simulation.monthlyIncomeDeltaCents,
        oneTimeExpenseCents: p.simulation.oneTimeExpenseCents,
      };
    default:
      return {};
  }
}

function summarizeToolData(name: string, data: unknown): string[] {
  if (!data || typeof data !== 'object') return [String(data ?? '')];
  const d = data as Record<string, unknown>;
  if (typeof d.error === 'string') return [`Erro: ${d.error}`];

  const lines: string[] = [];
  switch (name) {
    case 'get_dashboard_summary': {
      lines.push(`Mês: ${String(d.month ?? '')}`);
      lines.push(`Saldo atual (confirmado): ${String(d.currentBalance ?? '')}`);
      lines.push(`Saldo previsto (estimativa): ${String(d.forecastBalance ?? '')}`);
      const low = d.lowestBalance60d as { date?: string; balance?: string } | undefined;
      if (low?.balance) lines.push(`Menor saldo 60d: ${low.balance} em ${low.date ?? ''}`);
      lines.push(`Receitas efetivadas: ${String(d.incomeSettled ?? '')}`);
      lines.push(`Despesas efetivadas: ${String(d.expenseSettled ?? '')}`);
      lines.push(`A pagar: ${String(d.toPay ?? '')} (atrasados: ${String(d.overdueCount ?? 0)})`);
      const cats = Array.isArray(d.topCategories)
        ? (d.topCategories as { name?: string; amount?: string }[]).slice(0, 5)
        : [];
      if (cats.length) {
        lines.push(
          `Principais categorias: ${cats.map((c) => `${c.name ?? ''} ${c.amount ?? ''}`).join(', ')}`,
        );
      }
      return lines;
    }
    case 'get_category_spending': {
      lines.push(
        `Período: ${String(d.from ?? '')} a ${String(d.to ?? '')} (${d.kind === 'income' ? 'receitas' : 'despesas'})`,
      );
      lines.push(`Total: ${String(d.total ?? '')}`);
      const items = Array.isArray(d.items)
        ? (d.items as { category?: string; amount?: string }[]).slice(0, 12)
        : [];
      for (const it of items) {
        lines.push(`- ${it.category ?? 'Categoria'}: ${it.amount ?? ''}`);
      }
      return lines;
    }
    case 'get_top_expenses': {
      lines.push(`Período: ${String(d.from ?? '')} a ${String(d.to ?? '')}`);
      const items = Array.isArray(d.items)
        ? (d.items as { date?: string; description?: string; category?: string; amount?: string }[])
        : [];
      for (const it of items.slice(0, 10)) {
        lines.push(
          `- ${it.date ?? ''} | ${it.description ?? ''} (${it.category ?? ''}): ${it.amount ?? ''}`,
        );
      }
      return lines;
    }
    case 'get_cards_and_invoices': {
      const cards = Array.isArray(d.cards)
        ? (d.cards as {
            card?: string;
            totalOpen?: string;
            invoices?: { month?: string; dueDate?: string; status?: string; remaining?: string }[];
          }[])
        : [];
      for (const c of cards) {
        const invs = (c.invoices ?? [])
          .slice(0, 4)
          .map(
            (i) =>
              `${i.month ?? ''} (${i.status ?? ''}, vence ${i.dueDate ?? ''}): ${i.remaining ?? ''}`,
          )
          .join('; ');
        lines.push(
          `- ${c.card ?? 'Cartão'}: total aberto ${c.totalOpen ?? ''}${invs ? ` | ${invs}` : ''}`,
        );
      }
      return lines;
    }
    case 'get_projection': {
      lines.push(`Saldo inicial: ${String(d.startingBalance ?? '')}`);
      const low = d.lowestNext60Days as { date?: string; balance?: string } | null | undefined;
      if (low?.balance)
        lines.push(`Menor saldo 60d (estimado): ${low.balance} em ${low.date ?? ''}`);
      const months = Array.isArray(d.months)
        ? (d.months as {
            month?: string;
            income?: string;
            fixedExpenses?: string;
            invoices?: string;
            debts?: string;
            otherExpenses?: string;
            closingBalance?: string;
          }[])
        : [];
      for (const m of months.slice(0, 12)) {
        lines.push(
          `- ${m.month ?? ''}: ent ${m.income ?? ''} | fix ${m.fixedExpenses ?? ''} | fat ${m.invoices ?? ''} | div ${m.debts ?? ''} | out ${m.otherExpenses ?? ''} | final ${m.closingBalance ?? ''}`,
        );
      }
      lines.push('Nota: valores futuros são estimativas.');
      return lines;
    }
    case 'get_debts_summary': {
      const debts = Array.isArray(d.debts)
        ? (d.debts as {
            name?: string;
            direction?: string;
            outstandingPrincipal?: string;
            remainingCount?: number;
          }[])
        : [];
      if (!debts.length) return ['Nenhuma dívida ativa.'];
      for (const item of debts.slice(0, 10)) {
        const dir = item.direction === 'a_receber' ? 'a receber' : 'a pagar';
        lines.push(
          `- ${item.name ?? ''} (${dir}): ${item.outstandingPrincipal ?? ''} (${item.remainingCount ?? 0} parcelas)`,
        );
      }
      return lines;
    }
    case 'get_insights': {
      lines.push(`Mês: ${String(d.month ?? '')}`);
      if (d.incomeCommitmentPct !== null && d.incomeCommitmentPct !== undefined) {
        lines.push(`Comprometimento da renda: ${String(d.incomeCommitmentPct)}%`);
      }
      lines.push(`Assinaturas: ${String(d.subscriptionsTotal ?? '')}`);
      const spikes = Array.isArray(d.categorySpikes)
        ? (d.categorySpikes as {
            category?: string;
            increasePct?: number;
            current?: string;
            previousAvg?: string;
          }[])
        : [];
      for (const s of spikes.slice(0, 4)) {
        lines.push(
          `- Aumento em ${s.category ?? ''}: +${s.increasePct ?? 0}% (${s.current ?? ''} vs média ${s.previousAvg ?? ''})`,
        );
      }
      const incs = Array.isArray(d.recurringIncreases)
        ? (d.recurringIncreases as {
            description?: string;
            increasePct?: number;
            lastAmount?: string;
            previousAvg?: string;
          }[])
        : [];
      for (const r of incs.slice(0, 4)) {
        lines.push(
          `- Reajuste ${r.description ?? ''}: +${r.increasePct ?? 0}% (${r.lastAmount ?? ''} vs ${r.previousAvg ?? ''})`,
        );
      }
      return lines;
    }
    case 'simulate_scenario': {
      lines.push(`Cenário: ${String(d.label ?? '')}`);
      lines.push(`Saldo final base: ${String(d.baseEndBalance ?? '')}`);
      lines.push(`Saldo final simulado (estimativa): ${String(d.endBalance ?? '')}`);
      lines.push(`Diferença no fim: ${String(d.deltaEndBalance ?? '')}`);
      lines.push(`Menor saldo no período: ${String(d.lowestBalance ?? '')}`);
      lines.push(`Capacidade mensal de poupança: ${String(d.monthlySavingsCapacity ?? '')}`);
      if (Array.isArray(d.negativeMonths) && d.negativeMonths.length > 0) {
        lines.push(`Meses negativos: ${d.negativeMonths.join(', ')}`);
      }
      return lines;
    }
    default: {
      const text = JSON.stringify(data);
      return text ? [text.slice(0, 600)] : [];
    }
  }
}

/**
 * Formata resultados pré-buscados em linhas curtas legíveis para o LLM,
 * truncando apenas em limites de linha inteira (nunca no meio de um JSON).
 */
export function formatPrefetchContext(
  results: readonly { name: string; label: string; data: unknown }[],
  maxChars = 3500,
): string {
  const out: string[] = [];
  let used = 0;
  for (const r of results) {
    const blockLines = [`[${r.label}]`, ...summarizeToolData(r.name, r.data)];
    for (const line of blockLines) {
      const addLen = line.length + (out.length > 0 ? 1 : 0);
      if (used + addLen > maxChars) return out.join('\n');
      out.push(line);
      used += addLen;
    }
    if (used + 1 <= maxChars) {
      out.push('');
      used += 1;
    }
  }
  return out.join('\n').trim();
}
