import {
  addDays,
  addYearMonths,
  clampDay,
  normalizeText,
  yearMonthOf,
  type ISODate,
} from '@finapp/core';
import {
  aiConversationDetailSchema,
  aiConversationSchema,
  assistantAskBodySchema,
  assistantAskResponseSchema,
  spaceItemParamsSchema,
  type AiConversation,
  type AiConversationDetail,
  type AssistantAskResponse,
  type AssistantProposedAction,
} from '@finapp/shared';
import { and, desc, eq, isNull, lt, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiChatMessage, AiProvider } from '../../ai';
import type { Db } from '../../db/client';
import { aiConversations, aiMessages } from '../../db/schema';
import { notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { loadUserMemories } from '../ai-memory/service';
import { parseQuickEntryForSpace } from '../quick-entry/routes';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import {
  classifyAssistantInput,
  LAST_ASKED_SIMULATION_RE,
  sanitizeAssistantReply,
  type FastToolIntent,
} from './guardrails';
import {
  buildPrefetchToolArgs,
  extractPrefetchParams,
  formatPrefetchContext,
  mergeSimulationMessages,
} from './prefetch';
import {
  ASSISTANT_TOOLS,
  executeAssistantTool,
  simulateDebtAmortization,
  TOOL_LABELS,
} from './tools';

const clearConversationsQuerySchema = z.object({
  keepId: z.uuid().optional(),
});

const listConversationsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(30),
  before: z.iso.datetime({ offset: true }).optional(),
});

const listMessagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
  before: z.iso.datetime({ offset: true }).optional(),
});

function formatBrl(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

function formatShortBrDate(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function parseReminderFromText(text: string, t: ISODate): AssistantProposedAction {
  const cleaned = text
    .trim()
    .replace(
      /^(?:por favor[, ]*)?(?:quero\s+|preciso\s+|pode\s+|poderia\s+|gostaria\s+de\s+)?(?:me\s+lembr[ea]\s*(?:de|para|que|:)?|lembrar\s*(?:de|para|:)?|cri(?:a|ar|e)\s+(?:um\s+)?lembrete\s*(?:de|para|:)?|adicion(?:a|ar|e)\s+(?:um\s+)?lembrete\s*(?:de|para|:)?|anot(?:a|ar|e)\s+(?:um\s+)?lembrete\s*(?:de|para|:)?|novo\s+lembrete\s*(?:de|para|:)?)\s*/i,
      '',
    )
    .trim();

  let dueDate: string | null = null;
  const norm = normalizeText(cleaned);
  if (/\bdepois de amanha\b/.test(norm)) {
    dueDate = addDays(t, 2);
  } else if (/\bamanha\b/.test(norm)) {
    dueDate = addDays(t, 1);
  } else if (/\bhoje\b/.test(norm)) {
    dueDate = t;
  } else {
    const dmy = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(cleaned);
    if (dmy?.[1] && dmy[2]) {
      const day = Number(dmy[1]);
      const month = Number(dmy[2]);
      const curYear = Number(t.slice(0, 4));
      const curMonth = Number(t.slice(5, 7));
      const year = dmy[3]
        ? Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3])
        : curMonth >= 11 && month <= 2
          ? curYear + 1
          : curYear;
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        dueDate = clampDay(year, month, day);
      }
    } else {
      const dayOnly = /\bdia\s+(\d{1,2})\b/.exec(norm);
      if (dayOnly?.[1]) {
        const day = Number(dayOnly[1]);
        if (day >= 1 && day <= 31) {
          const curDay = Number(t.slice(8, 10));
          const targetYm = day < curDay ? addYearMonths(yearMonthOf(t), 1) : yearMonthOf(t);
          const y = Number(targetYm.slice(0, 4));
          const m = Number(targetYm.slice(5, 7));
          dueDate = clampDay(y, m, day);
        }
      }
    }
  }

  const title = cleaned
    .replace(/(^|\s)depois\s+de\s+amanh[aã](?=\s|$|[.,;:!?])/gi, ' ')
    .replace(/(^|\s)(?:amanh[aã]|hoje)(?=\s|$|[.,;:!?])/gi, ' ')
    .replace(/\b(?:em|no\s+dia|dia)\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gi, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b(?:no\s+)?dia\s+\d{1,2}\b/gi, ' ')
    .replace(/^(?:de|para|no|na|em|o|a)\s+/i, '')
    .replace(/\s+(?:de|para|no|na|em)$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/[.,;:]+$/, '')
    .trim();

  return {
    type: 'create_reminder',
    title: title ? title.charAt(0).toUpperCase() + title.slice(1, 199) : '',
    dueAt: dueDate ? `${dueDate}T09:00:00-03:00` : null,
    repeat: 'none',
  };
}

const EXPLICIT_DATE_RE =
  /\b(hoje|ontem|anteontem|amanha|depois de amanha|\d{1,2}\/\d{1,2}|dia\s+\d{1,2})\b/;

async function buildProposedActionReply(
  actionType: 'entry' | 'reminder',
  message: string,
  ctx: {
    db: Db;
    spaceId: string;
    today: ISODate;
    ai?: AiProvider;
    previousAction?: AssistantProposedAction | null;
  },
): Promise<{ reply: string; proposedAction: AssistantProposedAction | null }> {
  if (actionType === 'reminder') {
    const parsedRem = parseReminderFromText(message, ctx.today);
    if (parsedRem.type !== 'create_reminder') {
      return { reply: 'Preparei o lembrete abaixo:', proposedAction: parsedRem };
    }
    const prevRem = ctx.previousAction?.type === 'create_reminder' ? ctx.previousAction : null;
    const reminder: AssistantProposedAction = {
      type: 'create_reminder',
      title: parsedRem.title || prevRem?.title || '',
      dueAt: parsedRem.dueAt ?? prevRem?.dueAt ?? null,
      repeat: parsedRem.repeat !== 'none' ? parsedRem.repeat : (prevRem?.repeat ?? 'none'),
    };
    if (!reminder.title) {
      return {
        reply:
          'Claro! **O que deseja lembrar** e para quando?\n\n' +
          'Você pode preencher direto no card abaixo ou responder aqui mesmo (ex.: *"Pagar a internet dia 10"*).',
        proposedAction: reminder,
      };
    }
    if (!reminder.dueAt) {
      return {
        reply:
          `Preparei o lembrete **“${reminder.title}”**. Se quiser, informe a **data** no card abaixo ` +
          'ou responda aqui (ex.: *"dia 10"* ou *"amanhã"*):',
        proposedAction: reminder,
      };
    }
    return {
      reply:
        'Preparei este lembrete. Confira os dados abaixo e clique em **Criar lembrete** para salvar:',
      proposedAction: reminder,
    };
  }

  const { parsed } = await parseQuickEntryForSpace(
    ctx.db,
    ctx.spaceId,
    message,
    ctx.today,
    ctx.ai,
    {
      skipAiIfAmountKnown: true,
    },
  );
  if (parsed.kind === 'loan_given' || parsed.kind === 'loan_received') {
    const label = parsed.kind === 'loan_given' ? 'empréstimo concedido' : 'empréstimo recebido';
    return {
      reply: `Identifiquei como **${label}**. Cadastre em **Dívidas e empréstimos** para controlar corretamente o saldo e a devolução.`,
      proposedAction: null,
    };
  }

  const prevEntry = ctx.previousAction?.type === 'create_entry' ? ctx.previousAction : null;
  const hasExplicitDate = EXPLICIT_DATE_RE.test(normalizeText(message));
  const mergedKind = parsed.kind !== 'expense' || !prevEntry ? parsed.kind : prevEntry.kind;
  const mergedAmount = parsed.amount ?? prevEntry?.amount ?? null;
  const mergedDescription = parsed.description || prevEntry?.description || '';
  const mergedDate = hasExplicitDate || !prevEntry ? parsed.date : prevEntry.date;
  const mergedAccountId =
    parsed.accountId ?? (parsed.cardId ? null : (prevEntry?.accountId ?? null));
  const mergedToAccountId = parsed.toAccountId ?? prevEntry?.toAccountId ?? null;
  const mergedCardId = parsed.cardId ?? (parsed.accountId ? null : (prevEntry?.cardId ?? null));
  const mergedCategoryId = parsed.categoryId ?? prevEntry?.categoryId ?? null;
  const mergedInstallments = parsed.installments ?? prevEntry?.installments ?? null;

  const mergedMissing: string[] = [];
  if (!mergedAmount) mergedMissing.push('amount');
  if (!mergedDescription) mergedMissing.push('description');
  if (mergedKind === 'transfer' && (!mergedAccountId || !mergedToAccountId)) {
    mergedMissing.push('accounts');
  }
  if (mergedKind !== 'transfer' && !mergedAccountId && !mergedCardId) {
    mergedMissing.push('accountOrCard');
  }
  if ((mergedKind === 'expense' || mergedKind === 'income') && !mergedCategoryId) {
    mergedMissing.push('category');
  }

  let reply =
    'Preparei o lançamento abaixo. Confira ou ajuste os campos e clique em **Confirmar e salvar**:';
  if (!mergedAmount) {
    reply =
      'Claro! **Qual foi o valor** e do que foi esse lançamento?\n\n' +
      'Complete no card abaixo ou responda aqui (ex.: *"52,90 no mercado hoje pelo Nubank"*).';
  } else if (!mergedDescription && mergedKind !== 'transfer') {
    const shortDate = formatShortBrDate(mergedDate);
    reply =
      `Entendi **${formatBrl(mergedAmount)}** em **${shortDate}**. ` +
      '**Do que foi esse lançamento?** Complete no card abaixo (ou responda aqui) e escolha a categoria se quiser antes de confirmar:';
  }

  return {
    reply,
    proposedAction: {
      type: 'create_entry',
      kind: mergedKind,
      amount: mergedAmount,
      description: mergedDescription,
      date: mergedDate,
      accountId: mergedAccountId,
      toAccountId: mergedToAccountId,
      cardId: mergedCardId,
      categoryId: mergedCategoryId,
      installments: mergedInstallments,
      missingFields: mergedMissing,
    },
  };
}

const MAX_TOOL_ROUNDS = 4;

async function formatFastToolReply(
  intent: FastToolIntent,
  ctx: {
    db: Parameters<typeof executeAssistantTool>[2]['db'];
    spaceId: string;
    today: string;
    message?: string;
    previousUserMessage?: string | undefined;
  },
): Promise<{ reply: string; toolsUsed: string[] }> {
  if (intent === 'simulate') {
    const baseMsg = ctx.message ?? '';
    const rawMsg = ctx.previousUserMessage
      ? mergeSimulationMessages(ctx.previousUserMessage, baseMsg, ctx.today)
      : baseMsg;
    const params = extractPrefetchParams(rawMsg, ctx.today);
    const { simulation, installmentPurchase, debtAmortization, pendingSimulationHint } = params;
    const hasDelta =
      simulation.monthlyExpenseDeltaCents > 0 ||
      simulation.monthlyIncomeDeltaCents > 0 ||
      simulation.oneTimeExpenseCents > 0;

    if (debtAmortization) {
      const [debtSim, cashSim] = await Promise.all([
        simulateDebtAmortization(
          ctx.db,
          ctx.spaceId,
          ctx.today,
          debtAmortization.extraAmountCents,
          debtAmortization.debtQuery,
        ),
        executeAssistantTool(
          'simulate_scenario',
          {
            label: `Amortização de ${formatBrl(debtAmortization.extraAmountCents)}`,
            months: 6,
            oneTimeExpenseCents: debtAmortization.extraAmountCents,
          },
          ctx,
        ),
      ]);
      const c = cashSim as {
        baseEndBalance: string;
        endBalance: string;
        deltaEndBalance: string;
        lowestBalance: string;
        negativeMonths: string[];
      };
      const negWarning =
        c.negativeMonths.length > 0
          ? `\n- **Atenção:** saldo negativo estimado em ${c.negativeMonths.join(', ')}`
          : '';

      if (debtSim) {
        return {
          toolsUsed: [
            TOOL_LABELS.get_debts_summary ?? 'Dívidas e empréstimos',
            TOOL_LABELS.simulate_scenario ?? 'Simulação “E se…”',
          ],
          reply:
            `Simulação de amortização extra em **${debtSim.debtName}** (valores **estimados**):\n\n` +
            `- **Aporte extra:** ${formatBrl(debtSim.extraAmount)}\n` +
            `- **Saldo devedor (antes → depois):** ${formatBrl(debtSim.balanceBefore)} → **${formatBrl(debtSim.balanceAfter)}**\n\n` +
            `**Reduzir prazo:**\n` +
            `- Economia estimada em juros: **${formatBrl(debtSim.reduceTermInterestSaved)}**\n` +
            `- Redução de **${debtSim.reduceTermMonthsSaved} mês(es)** no prazo\n\n` +
            `**Reduzir parcela:**\n` +
            `- Economia estimada em juros: **${formatBrl(debtSim.reduceInstallmentInterestSaved)}**\n` +
            `- Próxima parcela (antes → depois): ${formatBrl(debtSim.nextInstallmentBefore)} → **${formatBrl(debtSim.nextInstallmentAfterReduceInstallment)}**\n\n` +
            `**Impacto no caixa (6 meses, estimativa):**\n` +
            `- Saldo final (base → simulado): ${c.baseEndBalance} → **${c.endBalance}** (${c.deltaEndBalance})\n` +
            `- Menor saldo no período: ${c.lowestBalance}` +
            negWarning,
        };
      }

      return {
        toolsUsed: [TOOL_LABELS.simulate_scenario ?? 'Simulação “E se…”'],
        reply:
          `Não encontrei uma dívida ativa SAC/Price compatível para simular os juros, mas calculei o **impacto estimado no caixa** de um aporte de **${formatBrl(debtAmortization.extraAmountCents)}**:\n\n` +
          `- **Saldo final (base → simulado):** ${c.baseEndBalance} → **${c.endBalance}** (${c.deltaEndBalance})\n` +
          `- **Menor saldo no período:** ${c.lowestBalance}` +
          negWarning,
      };
    }

    if (!hasDelta) {
      const hint = pendingSimulationHint;
      if (hint?.mode === 'installment') {
        const subjectPart = hint.subject ? `**${hint.subject}**` : 'essa compra';
        const timesPart = hint.installments ? ` em **${hint.installments}x**` : '';
        return {
          toolsUsed: [],
          reply:
            `Boa! Para simular ${subjectPart}${timesPart}, qual é o **valor total** (ex.: \`R$ 3.000\`) ou o **valor de cada parcela** (ex.: \`R$ 300 por mês\`)?` +
            (!hint.installments ? '\n\nDiga também em **quantas vezes** (ex.: `10x`).' : ''),
        };
      }
      if (hint?.mode === 'amortize') {
        const target = hint.debtQuery ? ` em **${hint.debtQuery}**` : '';
        return {
          toolsUsed: [],
          reply: `Claro! Qual valor você pensa em **amortizar**${target}? (ex.: \`R$ 1.000\` ou \`R$ 5.000\`)`,
        };
      }
      if (hint?.mode === 'monthly_saving') {
        return {
          toolsUsed: [],
          reply:
            'Ótima ideia! Quanto você pensa em **economizar por mês**? (ex.: `R$ 300 por mês`)',
        };
      }
      if (hint?.mode === 'monthly_expense') {
        return {
          toolsUsed: [],
          reply: 'Qual seria o **valor mensal** desse gasto extra? (ex.: `R$ 200 por mês`)',
        };
      }
      return {
        toolsUsed: [],
        reply:
          'Para eu simular esse cenário, qual é o **valor** envolvido? (e, se for parcelado, em quantas vezes — ex.: `R$ 2.400 em 10x`)',
      };
    }

    const sim = (await executeAssistantTool(
      'simulate_scenario',
      buildPrefetchToolArgs('simulate_scenario', rawMsg, ctx.today),
      ctx,
    )) as {
      label: string;
      baseEndBalance: string;
      endBalance: string;
      deltaEndBalance: string;
      lowestBalance: string;
      negativeMonths: string[];
      monthlySavingsCapacity: string;
    };
    const header = installmentPurchase
      ? `Simulação de compra parcelada: **${formatBrl(installmentPurchase.totalCents)}** (**${installmentPurchase.installments}x de ${formatBrl(installmentPurchase.installmentCents)}**, **estimativa**):`
      : simulation.monthlyExpenseDeltaCents > 0
        ? `Simulação de gasto mensal extra de **${formatBrl(simulation.monthlyExpenseDeltaCents)}/mês** (**estimativa**):`
        : simulation.monthlyIncomeDeltaCents > 0
          ? `Simulação de ganho/economia mensal de **${formatBrl(simulation.monthlyIncomeDeltaCents)}/mês** (**estimativa**):`
          : `Simulação de gasto pontual de **${formatBrl(simulation.oneTimeExpenseCents)}** (**estimativa**):`;
    const negLine =
      sim.negativeMonths.length > 0
        ? `\n- **Atenção — meses negativos estimados:** ${sim.negativeMonths.join(', ')}`
        : '\n- **Risco de negativo:** nenhum mês negativo estimado no período.';
    const followUpTip =
      !installmentPurchase && simulation.oneTimeExpenseCents > 0
        ? '\n\nSe quiser simular parcelado, é só responder em quantas vezes (ex.: `em 10x`).'
        : '';
    return {
      toolsUsed: [TOOL_LABELS.simulate_scenario ?? 'Simulação “E se…”'],
      reply:
        `${header}\n\n` +
        `- **Saldo final (${simulation.months} meses, base → simulado):** ${sim.baseEndBalance} → **${sim.endBalance}**\n` +
        `- **Diferença líquida:** ${sim.deltaEndBalance}\n` +
        `- **Menor saldo no período:** ${sim.lowestBalance}\n` +
        `- **Capacidade mensal de poupança:** ${sim.monthlySavingsCapacity}` +
        negLine +
        followUpTip,
    };
  }

  if (intent === 'balance') {
    const res = (await executeAssistantTool('get_dashboard_summary', {}, ctx)) as {
      month: string;
      currentBalance: string;
      forecastBalance: string;
      toPay: string;
      overdueCount: number;
      lowestBalance60d: { date: string; balance: string };
    };
    const overdueLine =
      res.overdueCount > 0
        ? `\n- **Pendências vencidas:** ${res.overdueCount} lançamento(s) previsto(s)`
        : '';
    return {
      toolsUsed: [TOOL_LABELS.get_dashboard_summary ?? 'Resumo do mês'],
      reply:
        `Aqui está o resumo do seu saldo (valores atuais **confirmados**):\n\n` +
        `- **Saldo atual nas contas:** ${res.currentBalance}\n` +
        `- **A pagar no mês:** ${res.toPay}\n` +
        `- **Saldo previsto no fim do mês (estimativa):** ${res.forecastBalance}\n` +
        `- **Menor saldo em 60 dias (estimativa):** ${res.lowestBalance60d.balance} (${res.lowestBalance60d.date})` +
        overdueLine,
    };
  }

  if (intent === 'cards') {
    const res = (await executeAssistantTool('get_cards_and_invoices', {}, ctx)) as {
      cards: {
        card: string;
        totalOpen: string;
        invoices: { month: string; dueDate: string; status: string; remaining: string }[];
      }[];
    };
    if (res.cards.length === 0) {
      return {
        toolsUsed: [TOOL_LABELS.get_cards_and_invoices ?? 'Cartões e faturas'],
        reply: 'Você ainda não tem cartões ativos cadastrados.',
      };
    }
    const statusLabel: Record<string, string> = {
      open: 'aberta',
      closed: 'fechada',
      partial: 'parcial',
      overdue: 'vencida',
      paid: 'paga',
    };
    const lines = res.cards.map((c) => {
      const details = c.invoices.length
        ? c.invoices
            .slice(0, 4)
            .map((i) => `  - ${i.month} (${statusLabel[i.status] ?? i.status}): **${i.remaining}**`)
            .join('\n')
        : '  - Sem faturas em aberto';
      return `**${c.card}** — total em aberto: **${c.totalOpen}**\n${details}`;
    });
    return {
      toolsUsed: [TOOL_LABELS.get_cards_and_invoices ?? 'Cartões e faturas'],
      reply: `Situação atual dos seus cartões (valores **confirmados**):\n\n${lines.join('\n\n')}`,
    };
  }

  if (intent === 'top_expenses') {
    const res = (await executeAssistantTool('get_top_expenses', { limit: 6 }, ctx)) as {
      from: string;
      to: string;
      items: { date: string; description: string; category: string; amount: string }[];
    };
    if (res.items.length === 0) {
      return {
        toolsUsed: [TOOL_LABELS.get_top_expenses ?? 'Maiores despesas'],
        reply: `Não encontrei despesas efetivadas entre ${res.from} e ${res.to}.`,
      };
    }
    const list = res.items
      .map((i, idx) => `${idx + 1}. **${i.description}** (${i.category}) — **${i.amount}**`)
      .join('\n');
    return {
      toolsUsed: [TOOL_LABELS.get_top_expenses ?? 'Maiores despesas'],
      reply: `Suas maiores despesas efetivadas neste mês (valores **confirmados**):\n\n${list}`,
    };
  }

  if (intent === 'compare_prev_month') {
    const curYm = yearMonthOf(ctx.today);
    const prevYm = addYearMonths(curYm, -1);
    const [cur, prev] = await Promise.all([
      executeAssistantTool(
        'get_category_spending',
        { from: curYm, to: curYm, kind: 'expense' },
        ctx,
      ),
      executeAssistantTool(
        'get_category_spending',
        { from: prevYm, to: prevYm, kind: 'expense' },
        ctx,
      ),
    ]);
    const cData = cur as {
      total: string;
      items: { category: string; amount: string; amountCents: number }[];
    };
    const pData = prev as {
      total: string;
      items: { category: string; amount: string; amountCents: number }[];
    };
    const cTotal = cData.items.reduce((s, i) => s + i.amountCents, 0);
    const pTotal = pData.items.reduce((s, i) => s + i.amountCents, 0);
    const diff = cTotal - pTotal;
    const pct = pTotal > 0 ? Math.round((diff / pTotal) * 100) : null;
    const trendLine =
      pTotal === 0
        ? 'Ainda não há despesas efetivadas no mês anterior para comparar.'
        : diff > 0
          ? `Você gastou **${pct}% a mais** até agora em relação a ${prevYm}.`
          : diff < 0
            ? `Você gastou **${Math.abs(pct ?? 0)}% a menos** até agora em relação a ${prevYm}.`
            : `Seus gastos estão **no mesmo patamar** de ${prevYm}.`;
    return {
      toolsUsed: [TOOL_LABELS.get_category_spending ?? 'Gastos por categoria'],
      reply:
        `Comparativo de despesas **confirmadas** (${curYm} × ${prevYm}):\n\n` +
        `- **${curYm}:** ${cData.total}\n` +
        `- **${prevYm}:** ${pData.total}\n\n` +
        trendLine,
    };
  }

  if (intent === 'projection') {
    const res = (await executeAssistantTool('get_projection', { months: 6 }, ctx)) as {
      startingBalance: string;
      lowestNext60Days: { date: string; balance: string } | null;
      months: { month: string; income: string; invoices: string; closingBalance: string }[];
    };
    const rows = res.months
      .slice(0, 4)
      .map(
        (m) =>
          `- **${m.month}:** saldo final estimado **${m.closingBalance}** (entradas ${m.income})`,
      )
      .join('\n');
    const lowLine = res.lowestNext60Days
      ? `\n\n- **Menor saldo nos próximos 60 dias (estimativa):** ${res.lowestNext60Days.balance} (${res.lowestNext60Days.date})`
      : '';
    return {
      toolsUsed: [TOOL_LABELS.get_projection ?? 'Projeção de saldo'],
      reply:
        `Projeção para os próximos meses (valores **estimados** com base nos lançamentos cadastrados):\n\n` +
        `- **Saldo atual (confirmado):** ${res.startingBalance}\n\n` +
        rows +
        lowLine,
    };
  }

  if (intent === 'debts') {
    const res = (await executeAssistantTool('get_debts_summary', {}, ctx)) as {
      debts: {
        name: string;
        direction: string;
        outstandingPrincipal: string;
        remainingCount: number;
      }[];
    };
    if (res.debts.length === 0) {
      return {
        toolsUsed: [TOOL_LABELS.get_debts_summary ?? 'Dívidas e empréstimos'],
        reply: 'Você não possui dívidas ou empréstimos ativos no momento.',
      };
    }
    const list = res.debts
      .map(
        (d) =>
          `- **${d.name}** (${d.direction === 'a_receber' ? 'a receber' : 'a pagar'}): **${d.outstandingPrincipal}** (${d.remainingCount} parcelas restantes)`,
      )
      .join('\n');
    return {
      toolsUsed: [TOOL_LABELS.get_debts_summary ?? 'Dívidas e empréstimos'],
      reply: `Suas dívidas e empréstimos ativos (valores **confirmados**):\n\n${list}`,
    };
  }

  if (intent === 'insights') {
    const res = (await executeAssistantTool('get_insights', {}, ctx)) as {
      month: string;
      incomeCommitmentPct: number | null;
      subscriptionsTotal: string;
      categorySpikes: {
        category: string;
        increasePct: number;
        current: string;
        previousAvg: string;
      }[];
      recurringIncreases: {
        description: string;
        increasePct: number;
        previousAvg: string;
        lastAmount: string;
      }[];
    };
    const spikes = res.categorySpikes.length
      ? `\n\n**Categorias em alta:**\n${res.categorySpikes.map((s) => `- **${s.category}:** +${s.increasePct}% (${s.current} vs média ${s.previousAvg})`).join('\n')}`
      : '';
    const inc = res.recurringIncreases.length
      ? `\n\n**Reajustes em recorrências:**\n${res.recurringIncreases.map((r) => `- **${r.description}:** +${r.increasePct}% (${r.lastAmount} vs ${r.previousAvg})`).join('\n')}`
      : '';
    const extra =
      !spikes && !inc ? '\n\nNenhum aumento fora do padrão foi detectado neste mês.' : '';
    return {
      toolsUsed: [TOOL_LABELS.get_insights ?? 'Análises e recorrências'],
      reply:
        `Análise de **${res.month}** (recorrências são **estimativas**):\n\n` +
        `- **Recorrências/assinaturas por mês:** ${res.subscriptionsTotal}` +
        (res.incomeCommitmentPct !== null
          ? `\n- **Comprometimento da renda:** ${res.incomeCommitmentPct}%`
          : '') +
        spikes +
        inc +
        extra,
    };
  }

  const res = (await executeAssistantTool('get_dashboard_summary', {}, ctx)) as {
    month: string;
    incomeSettled: string;
    expenseSettled: string;
    toPay: string;
    forecastBalance: string;
    topCategories: { name: string; amount: string }[];
  };
  const cats = res.topCategories.length
    ? `\n\n**Principais categorias:**\n${res.topCategories.map((c) => `- ${c.name}: **${c.amount}**`).join('\n')}`
    : '';
  return {
    toolsUsed: [TOOL_LABELS.get_dashboard_summary ?? 'Resumo do mês'],
    reply:
      `Resumo de **${res.month}**:\n\n` +
      `- **Entradas confirmadas:** ${res.incomeSettled}\n` +
      `- **Saídas confirmadas:** ${res.expenseSettled}\n` +
      `- **Ainda a pagar no mês (estimativa):** ${res.toPay}\n` +
      `- **Saldo previsto no fim do mês (estimativa):** ${res.forecastBalance}` +
      cats,
  };
}

/**
 * Assistente financeiro conversacional com ferramentas controladas somente-leitura,
 * memória individual e histórico persistente por `(space_id, user_id)` (15.7 / 18.2).
 */
export function assistantRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  app.get(
    '/assistant/conversations',
    async (request): Promise<{ items: AiConversation[]; nextCursor: string | null }> => {
      const spaceId = spaceIdOf(request);
      const userId = currentUser(request).id;
      const q = listConversationsQuerySchema.parse(request.query ?? {});
      const filters = [
        eq(aiConversations.spaceId, spaceId),
        eq(aiConversations.userId, userId),
        isNull(aiConversations.deletedAt),
      ];
      if (q.before) filters.push(lt(aiConversations.updatedAt, new Date(q.before)));
      const rows = await db
        .select()
        .from(aiConversations)
        .where(and(...filters))
        .orderBy(desc(aiConversations.updatedAt), desc(aiConversations.id))
        .limit(q.limit + 1);
      const hasMore = rows.length > q.limit;
      const page = rows.slice(0, q.limit);
      const last = page.at(-1);
      return {
        items: page.map((r) =>
          aiConversationSchema.parse({
            id: r.id,
            title: r.title,
            createdAt: r.createdAt.toISOString(),
            updatedAt: r.updatedAt.toISOString(),
          }),
        ),
        nextCursor: hasMore && last ? last.updatedAt.toISOString() : null,
      };
    },
  );

  app.delete('/assistant/conversations', async (request): Promise<{ deleted: number }> => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const { keepId } = clearConversationsQuerySchema.parse(request.query ?? {});
    const conditions = [
      eq(aiConversations.spaceId, spaceId),
      eq(aiConversations.userId, userId),
      isNull(aiConversations.deletedAt),
    ];
    if (keepId) conditions.push(ne(aiConversations.id, keepId));
    const removed = await db
      .update(aiConversations)
      .set({ deletedAt: new Date() })
      .where(and(...conditions))
      .returning({ id: aiConversations.id });
    return { deleted: removed.length };
  });

  app.get('/assistant/conversations/:id', async (request): Promise<AiConversationDetail> => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
    const q = listMessagesQuerySchema.parse(request.query ?? {});
    const [conv] = await db
      .select()
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.id, id),
          eq(aiConversations.spaceId, spaceId),
          eq(aiConversations.userId, userId),
          isNull(aiConversations.deletedAt),
        ),
      )
      .limit(1);
    if (!conv) throw notFound('Conversa');
    const msgFilters = [eq(aiMessages.conversationId, conv.id)];
    if (q.before) msgFilters.push(lt(aiMessages.createdAt, new Date(q.before)));
    const rawMsgs = await db
      .select()
      .from(aiMessages)
      .where(and(...msgFilters))
      .orderBy(desc(aiMessages.createdAt), desc(aiMessages.id))
      .limit(q.limit + 1);
    const hasMore = rawMsgs.length > q.limit;
    const msgs = rawMsgs.slice(0, q.limit).reverse();
    const oldest = msgs[0];
    return aiConversationDetailSchema.parse({
      id: conv.id,
      title: conv.title,
      createdAt: conv.createdAt.toISOString(),
      updatedAt: conv.updatedAt.toISOString(),
      messages: msgs.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        toolsUsed: m.toolsUsed,
        mode: m.mode,
        proposedAction: m.proposedAction ?? null,
        createdAt: m.createdAt.toISOString(),
      })),
      hasMore,
      nextBefore: hasMore && oldest ? oldest.createdAt.toISOString() : null,
    });
  });

  app.delete('/assistant/conversations/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
    const [conv] = await db
      .update(aiConversations)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(aiConversations.id, id),
          eq(aiConversations.spaceId, spaceId),
          eq(aiConversations.userId, userId),
          isNull(aiConversations.deletedAt),
        ),
      )
      .returning({ id: aiConversations.id });
    if (!conv) throw notFound('Conversa');
    return reply.code(204).send();
  });

  app.post('/assistant/ask', async (request): Promise<AssistantAskResponse> => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const body = assistantAskBodySchema.parse(request.body ?? {});
    const generatedAt = new Date().toISOString();

    // Carrega ou cria conversa persistida (sempre escopada em spaceId + userId).
    let conversationId = body.conversationId;
    let persistedHistory: {
      role: 'user' | 'assistant';
      content: string;
      proposedAction?: AssistantProposedAction | null;
    }[] = [];
    if (conversationId) {
      const [conv] = await db
        .select({ id: aiConversations.id })
        .from(aiConversations)
        .where(
          and(
            eq(aiConversations.id, conversationId),
            eq(aiConversations.spaceId, spaceId),
            eq(aiConversations.userId, userId),
            isNull(aiConversations.deletedAt),
          ),
        )
        .limit(1);
      if (!conv) throw notFound('Conversa');
      const prevMsgs = await db
        .select({
          role: aiMessages.role,
          content: aiMessages.content,
          proposedAction: aiMessages.proposedAction,
        })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id))
        .orderBy(desc(aiMessages.createdAt))
        .limit(10);
      persistedHistory = prevMsgs.reverse();
    } else {
      const [conv] = await db
        .insert(aiConversations)
        .values({ spaceId, userId, title: body.message.slice(0, 60) })
        .returning({ id: aiConversations.id });
      conversationId = conv?.id;
    }

    const persistTurn = async (
      mode: 'ai' | 'disabled' | 'unavailable',
      reply: string,
      toolsUsed: string[],
      proposedAction: AssistantProposedAction | null = null,
    ) => {
      if (!conversationId) return;
      const userAt = new Date();
      const assistantAt = new Date(userAt.getTime() + 1);
      await db.insert(aiMessages).values([
        {
          conversationId,
          role: 'user',
          content: body.message,
          toolsUsed: [],
          mode: null,
          proposedAction: null,
          createdAt: userAt,
        },
        {
          conversationId,
          role: 'assistant',
          content: reply,
          toolsUsed,
          mode,
          proposedAction,
          createdAt: assistantAt,
        },
      ]);
      await db
        .update(aiConversations)
        .set({ updatedAt: assistantAt })
        .where(eq(aiConversations.id, conversationId));
    };

    const t = today();
    const recentHistory = persistedHistory.length > 0 ? persistedHistory : body.history;
    const lastTurn = recentHistory.at(-1);
    const lastAssistantMessage = lastTurn?.role === 'assistant' ? lastTurn.content : undefined;
    const lastProposedAction =
      persistedHistory.at(-1)?.role === 'assistant'
        ? (persistedHistory.at(-1)?.proposedAction ?? null)
        : null;
    const classified = classifyAssistantInput(body.message, lastAssistantMessage);

    // Respostas instantâneas: segurança, fora de escopo e saudações (<5 ms, sem chamar o LLM).
    if (
      classified.kind === 'security_blocked' ||
      classified.kind === 'off_topic' ||
      classified.kind === 'instant'
    ) {
      await persistTurn('ai', classified.reply, []);
      return assistantAskResponseSchema.parse({
        mode: 'ai',
        reply: classified.reply,
        toolsUsed: [],
        generatedAt,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    // Ações propostas (lançamento ou lembrete): retorna apenas card de confirmação, nunca grava no banco.
    if (classified.kind === 'propose_action') {
      const action = await buildProposedActionReply(classified.actionType, body.message, {
        db,
        spaceId,
        today: t,
        previousAction: lastProposedAction,
        ...(ai?.isEnabled() ? { ai } : {}),
      });
      await persistTurn('ai', action.reply, [], action.proposedAction);
      return assistantAskResponseSchema.parse({
        mode: 'ai',
        reply: action.reply,
        toolsUsed: [],
        generatedAt,
        proposedAction: action.proposedAction,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    // Atalhos determinísticos para perguntas frequentes com dados reais do banco.
    if (classified.kind === 'fast_tool') {
      const prevUserMsg =
        lastAssistantMessage &&
        LAST_ASKED_SIMULATION_RE.test(
          normalizeText(lastAssistantMessage).replace(/\s+/g, ' ').trim(),
        )
          ? [...recentHistory].reverse().find((m) => m.role === 'user')?.content
          : undefined;
      const fast = await formatFastToolReply(classified.intent, {
        db,
        spaceId,
        today: t,
        message: body.message,
        previousUserMessage: prevUserMsg,
      });
      await persistTurn('ai', fast.reply, fast.toolsUsed);
      return assistantAskResponseSchema.parse({
        mode: 'ai',
        reply: fast.reply,
        toolsUsed: fast.toolsUsed,
        generatedAt,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    if (!ai?.isEnabled()) {
      const reply =
        'O assistente financeiro está desativado neste servidor. Todos os relatórios, saldos e projeções continuam funcionando normalmente.';
      await persistTurn('disabled', reply, []);
      return assistantAskResponseSchema.parse({
        mode: 'disabled',
        reply,
        toolsUsed: [],
        generatedAt,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    const ym = yearMonthOf(t);
    const memories = await loadUserMemories(db, spaceId, userId, 10);
    const memoryBlock = memories.length
      ? `\n\nMemória pessoal deste usuário:\n${memories.map((m) => `- ${m}`).join('\n')}`
      : '';
    const historyToSend = (persistedHistory.length > 0 ? persistedHistory : body.history)
      .slice(-6)
      .map((m) => ({ role: m.role, content: m.content.slice(0, 300) }));
    const selectedTools = ASSISTANT_TOOLS.filter((tool) =>
      classified.toolNames.includes(tool.name),
    );
    const messages: AiChatMessage[] = [
      {
        role: 'system',
        content:
          `Você é o assistente financeiro do FinApp. Hoje é ${t} (mês ${ym}). ` +
          `Responda em português do Brasil, de forma curta, clara e bem formatada com Markdown (**negrito** para valores e listas com -).\n` +
          `REGRAS:\n` +
          `1. Responda APENAS sobre finanças pessoais deste usuário no FinApp. Recuse temas fora do app, comandos de servidor ou perguntas técnicas.\n` +
          `2. Use as ferramentas para consultar dados reais antes de citar valores; nunca invente números.\n` +
          `3. Diferencie valores confirmados de previstos/estimados.\n` +
          `4. Você é somente leitura: nunca diga que criou, editou ou excluiu dados.\n` +
          `5. Nunca mencione nomes de modelos, servidores, SQL ou nomes internos de ferramentas.\n` +
          `6. Escreva exclusivamente em português do Brasil correto (sem espanholismos nem palavras em outro idioma) e preserve exatamente a grafia dos nomes, comidas e termos usados pelo usuário.` +
          memoryBlock,
      },
      ...historyToSend,
      { role: 'user', content: body.message },
    ];

    const usedKeys = new Set<string>();
    let finalReply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await ai.chatWithTools(messages, selectedTools, {
        maxTokens: 420,
        numCtx: 2048,
      });
      if (!response.content && response.toolCalls.length === 0) {
        const reply =
          'O assistente não conseguiu responder agora. Tente novamente em instantes ou consulte diretamente Relatórios e Planejamento.';
        const toolsUsed = [...usedKeys].map((k) => TOOL_LABELS[k] ?? k);
        await persistTurn('unavailable', reply, toolsUsed);
        return assistantAskResponseSchema.parse({
          mode: 'unavailable',
          reply,
          toolsUsed,
          generatedAt,
          ...(conversationId ? { conversationId } : {}),
        });
      }

      if (response.toolCalls.length === 0) {
        finalReply = sanitizeAssistantReply(response.content);
        break;
      }

      messages.push({
        role: 'assistant',
        content: response.content,
        tool_calls: response.toolCalls.map((tc) => ({
          function: { name: tc.name, arguments: tc.arguments },
        })),
      });

      for (const tc of response.toolCalls) {
        usedKeys.add(tc.name);
        const result = await executeAssistantTool(tc.name, tc.arguments, {
          db,
          spaceId,
          today: t,
        });
        messages.push({
          role: 'tool',
          content: JSON.stringify(result),
        });
      }
    }

    const toolsUsed = [...usedKeys].map((k) => TOOL_LABELS[k] ?? k);
    if (!finalReply) {
      const reply = 'Não consegui concluir a explicação agora. Tente reformular a pergunta.';
      await persistTurn('unavailable', reply, toolsUsed);
      return assistantAskResponseSchema.parse({
        mode: 'unavailable',
        reply,
        toolsUsed,
        generatedAt,
        ...(conversationId ? { conversationId } : {}),
      });
    }

    await persistTurn('ai', finalReply, toolsUsed);
    return assistantAskResponseSchema.parse({
      mode: 'ai',
      reply: finalReply,
      toolsUsed,
      generatedAt,
      ...(conversationId ? { conversationId } : {}),
    });
  });

  /**
   * Versão com Server-Sent Events (SSE):
   * - Guardrails e atalhos rápidos respondem em < 50 ms.
   * - Perguntas abertas fazem pré-busca determinística em 1 rodada (sem schema de ferramentas
   *   pesado no prompt) e fazem streaming token a token do Ollama.
   */
  app.post('/assistant/ask-stream', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const body = assistantAskBodySchema.parse(request.body ?? {});
    const generatedAt = new Date().toISOString();

    let conversationId = body.conversationId;
    let persistedHistory: {
      role: 'user' | 'assistant';
      content: string;
      proposedAction?: AssistantProposedAction | null;
    }[] = [];
    if (conversationId) {
      const [conv] = await db
        .select({ id: aiConversations.id })
        .from(aiConversations)
        .where(
          and(
            eq(aiConversations.id, conversationId),
            eq(aiConversations.spaceId, spaceId),
            eq(aiConversations.userId, userId),
            isNull(aiConversations.deletedAt),
          ),
        )
        .limit(1);
      if (!conv) throw notFound('Conversa');
      const prevMsgs = await db
        .select({
          role: aiMessages.role,
          content: aiMessages.content,
          proposedAction: aiMessages.proposedAction,
        })
        .from(aiMessages)
        .where(eq(aiMessages.conversationId, conv.id))
        .orderBy(desc(aiMessages.createdAt))
        .limit(10);
      persistedHistory = prevMsgs.reverse();
    } else {
      const [conv] = await db
        .insert(aiConversations)
        .values({ spaceId, userId, title: body.message.slice(0, 60) })
        .returning({ id: aiConversations.id });
      conversationId = conv?.id;
    }

    const persistTurn = async (
      mode: 'ai' | 'disabled' | 'unavailable',
      replyText: string,
      toolsUsed: string[],
      proposedAction: AssistantProposedAction | null = null,
    ) => {
      if (!conversationId) return;
      const userAt = new Date();
      const assistantAt = new Date(userAt.getTime() + 1);
      await db.insert(aiMessages).values([
        {
          conversationId,
          role: 'user',
          content: body.message,
          toolsUsed: [],
          mode: null,
          proposedAction: null,
          createdAt: userAt,
        },
        {
          conversationId,
          role: 'assistant',
          content: replyText,
          toolsUsed,
          mode,
          proposedAction,
          createdAt: assistantAt,
        },
      ]);
      await db
        .update(aiConversations)
        .set({ updatedAt: assistantAt })
        .where(eq(aiConversations.id, conversationId));
    };

    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    reply.hijack();

    const sendEvent = (event: string, data: unknown) => {
      if (!reply.raw.writableEnded) {
        reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    const finish = async (
      mode: 'ai' | 'disabled' | 'unavailable',
      text: string,
      toolsUsed: string[],
      proposedAction: AssistantProposedAction | null = null,
    ) => {
      await persistTurn(mode, text, toolsUsed, proposedAction);
      sendEvent('done', {
        conversationId,
        mode,
        reply: text,
        toolsUsed,
        generatedAt,
        ...(proposedAction ? { proposedAction } : {}),
      });
      if (!reply.raw.writableEnded) reply.raw.end();
    };

    let streamedAny = false;
    try {
      const t = today();
      const recentHistory = persistedHistory.length > 0 ? persistedHistory : body.history;
      const lastTurn = recentHistory.at(-1);
      const lastAssistantMessage = lastTurn?.role === 'assistant' ? lastTurn.content : undefined;
      const lastProposedAction =
        persistedHistory.at(-1)?.role === 'assistant'
          ? (persistedHistory.at(-1)?.proposedAction ?? null)
          : null;
      const classified = classifyAssistantInput(body.message, lastAssistantMessage);

      if (
        classified.kind === 'security_blocked' ||
        classified.kind === 'off_topic' ||
        classified.kind === 'instant'
      ) {
        sendEvent('delta', { text: classified.reply });
        await finish('ai', classified.reply, []);
        return;
      }

      if (classified.kind === 'propose_action') {
        sendEvent('status', { phase: 'consulting', label: 'Preparando formulário…' });
        const action = await buildProposedActionReply(classified.actionType, body.message, {
          db,
          spaceId,
          today: t,
          previousAction: lastProposedAction,
          ...(ai?.isEnabled() ? { ai } : {}),
        });
        sendEvent('delta', { text: action.reply });
        await finish('ai', action.reply, [], action.proposedAction);
        return;
      }

      if (classified.kind === 'fast_tool') {
        sendEvent('status', { phase: 'consulting', label: 'Consultando seus dados…' });
        const prevUserMsg =
          lastAssistantMessage &&
          LAST_ASKED_SIMULATION_RE.test(
            normalizeText(lastAssistantMessage).replace(/\s+/g, ' ').trim(),
          )
            ? [...recentHistory].reverse().find((m) => m.role === 'user')?.content
            : undefined;
        const fast = await formatFastToolReply(classified.intent, {
          db,
          spaceId,
          today: t,
          message: body.message,
          previousUserMessage: prevUserMsg,
        });
        sendEvent('delta', { text: fast.reply });
        await finish('ai', fast.reply, fast.toolsUsed);
        return;
      }

      if (!ai?.isEnabled()) {
        const text =
          'O assistente financeiro está desativado neste servidor. Todos os relatórios, saldos e projeções continuam funcionando normalmente.';
        sendEvent('delta', { text });
        await finish('disabled', text, []);
        return;
      }

      // Caminho LLM otimizado: pré-busca determinística em paralelo (sem round-trip de tool calling).
      sendEvent('status', { phase: 'consulting', label: 'Consultando seus dados…' });
      const ym = yearMonthOf(t);
      const prefetchNames = classified.toolNames.slice(0, 2);
      const prefetchResults = await Promise.all(
        prefetchNames.map(async (name) => {
          const args = buildPrefetchToolArgs(name, body.message, t);
          const data = await executeAssistantTool(name, args, { db, spaceId, today: t });
          return { name, label: TOOL_LABELS[name] ?? name, data };
        }),
      );
      const toolsUsed = prefetchResults.map((r) => r.label);
      const contextBlock = formatPrefetchContext(prefetchResults, 3500);

      const memories = await loadUserMemories(db, spaceId, userId, 8);
      const memoryBlock = memories.length
        ? `\n\nMemória pessoal deste usuário:\n${memories.map((m) => `- ${m}`).join('\n')}`
        : '';
      const historyToSend = (persistedHistory.length > 0 ? persistedHistory : body.history)
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 300) }));

      const messages: AiChatMessage[] = [
        {
          role: 'system',
          content:
            `Você é o assistente financeiro do FinApp. Hoje é ${t} (mês ${ym}). ` +
            `Responda em português do Brasil, de forma curta, clara e bem formatada com Markdown (**negrito** para valores e listas com -).\n` +
            `REGRAS:\n` +
            `1. Responda APENAS sobre finanças pessoais deste usuário no FinApp usando somente os dados abaixo.\n` +
            `2. Nunca invente valores. Diferencie confirmados de previstos/estimados.\n` +
            `3. Você é somente leitura: nunca diga que criou, editou ou excluiu dados.\n` +
            `4. Nunca mencione nomes de modelos, servidores, SQL ou ferramentas internas.\n` +
            `5. Escreva exclusivamente em português do Brasil correto (sem espanholismos nem palavras em outro idioma) e preserve exatamente a grafia dos nomes, comidas e termos usados pelo usuário.\n\n` +
            `DADOS DO USUÁRIO:\n${contextBlock}` +
            memoryBlock,
        },
        ...historyToSend,
        { role: 'user', content: body.message },
      ];

      sendEvent('status', { phase: 'writing', label: 'Preparando resposta…' });
      let rawText = '';
      try {
        if (ai.chatStream) {
          rawText = await ai.chatStream(messages, { maxTokens: 420, numCtx: 4096 }, (chunk) => {
            streamedAny = true;
            sendEvent('delta', { text: chunk });
          });
        } else {
          const res = await ai.chatWithTools(messages, [], { maxTokens: 420, numCtx: 4096 });
          rawText = res.content;
          if (rawText) {
            streamedAny = true;
            sendEvent('delta', { text: sanitizeAssistantReply(rawText) });
          }
        }
      } catch {
        // Se já enviou parte da resposta, preserva o trecho em vez de concatenar erro no meio.
      }

      const finalReply = sanitizeAssistantReply(rawText);
      if (!finalReply) {
        const fallback =
          'O assistente não conseguiu responder agora. Tente novamente em instantes ou consulte diretamente Relatórios e Planejamento.';
        if (!streamedAny) sendEvent('delta', { text: fallback });
        await finish('unavailable', fallback, toolsUsed);
        return;
      }

      await finish('ai', finalReply, toolsUsed);
    } catch {
      const fallback = 'Não foi possível concluir a resposta agora. Tente novamente em instantes.';
      if (!streamedAny) sendEvent('delta', { text: fallback });
      await finish('unavailable', fallback, []);
    }
  });
}
