import { addDays, addYearMonths, normalizeText, yearMonthOf, type ISODate } from '@finapp/core';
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
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AiChatMessage, AiProvider } from '../../ai';
import type { Db } from '../../db/client';
import { aiConversations, aiMessages } from '../../db/schema';
import { notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { loadUserMemories } from '../ai-memory/service';
import { parseQuickEntryForSpace } from '../quick-entry/routes';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { classifyAssistantInput, sanitizeAssistantReply, type FastToolIntent } from './guardrails';
import { ASSISTANT_TOOLS, executeAssistantTool, TOOL_LABELS } from './tools';

function parseReminderFromText(text: string, t: ISODate): AssistantProposedAction {
  const cleaned = text
    .trim()
    .replace(
      /^(por favor[, ]*)?(me\s+lembr[ea]\s+(de|para|que)?|lembrar\s+(de|para)?|cria(r)?\s+(um\s+)?lembrete\s*(de|para|:)?|adiciona(r)?\s+(um\s+)?lembrete\s*(de|para|:)?|anota(r)?\s+(um\s+)?lembrete\s*(de|para|:)?)\s*/i,
      '',
    )
    .trim();

  let dueDate: string | null = null;
  const norm = normalizeText(cleaned);
  if (/\bamanha\b/.test(norm)) {
    dueDate = addDays(t, 1);
  } else if (/\bhoje\b/.test(norm)) {
    dueDate = t;
  } else {
    const dmy = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(cleaned);
    if (dmy?.[1] && dmy[2]) {
      const day = String(Number(dmy[1])).padStart(2, '0');
      const month = String(Number(dmy[2])).padStart(2, '0');
      const year = dmy[3] ? (dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]) : t.slice(0, 4);
      dueDate = `${year}-${month}-${day}`;
    }
  }

  const title = cleaned
    .replace(/\b(amanh[aã]|hoje)\b/gi, '')
    .replace(/\s+(em|no dia|dia)\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[.,;:]+$/, '')
    .trim();

  return {
    type: 'create_reminder',
    title: (title || cleaned || text.trim()).slice(0, 200),
    dueAt: dueDate ? `${dueDate}T09:00:00-03:00` : null,
    repeat: 'none',
  };
}

async function buildProposedActionReply(
  actionType: 'entry' | 'reminder',
  message: string,
  ctx: { db: Db; spaceId: string; today: ISODate; ai?: AiProvider },
): Promise<{ reply: string; proposedAction: AssistantProposedAction | null }> {
  if (actionType === 'reminder') {
    const reminder = parseReminderFromText(message, ctx.today);
    return {
      reply:
        'Preparei este lembrete. Confira os dados abaixo e clique em **Criar lembrete** para salvar:',
      proposedAction: reminder,
    };
  }

  const { parsed } = await parseQuickEntryForSpace(ctx.db, ctx.spaceId, message, ctx.today, ctx.ai);
  if (parsed.kind === 'loan_given' || parsed.kind === 'loan_received') {
    const label = parsed.kind === 'loan_given' ? 'empréstimo concedido' : 'empréstimo recebido';
    return {
      reply: `Identifiquei como **${label}**. Cadastre em **Dívidas e empréstimos** para controlar corretamente o saldo e a devolução.`,
      proposedAction: null,
    };
  }

  return {
    reply:
      'Preparei o lançamento abaixo. Confira ou ajuste os campos e clique em **Confirmar e salvar**:',
    proposedAction: {
      type: 'create_entry',
      kind: parsed.kind,
      amount: parsed.amount,
      description: parsed.description,
      date: parsed.date,
      accountId: parsed.accountId,
      toAccountId: parsed.toAccountId,
      cardId: parsed.cardId,
      categoryId: parsed.categoryId,
      installments: parsed.installments,
      missingFields: parsed.missingFields,
    },
  };
}

const MAX_TOOL_ROUNDS = 4;

async function formatFastToolReply(
  intent: FastToolIntent,
  ctx: { db: Parameters<typeof executeAssistantTool>[2]['db']; spaceId: string; today: string },
): Promise<{ reply: string; toolsUsed: string[] }> {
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
  app.get('/assistant/conversations', async (request): Promise<{ items: AiConversation[] }> => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const rows = await db
      .select()
      .from(aiConversations)
      .where(
        and(
          eq(aiConversations.spaceId, spaceId),
          eq(aiConversations.userId, userId),
          isNull(aiConversations.deletedAt),
        ),
      )
      .orderBy(desc(aiConversations.updatedAt))
      .limit(20);
    return {
      items: rows.map((r) =>
        aiConversationSchema.parse({
          id: r.id,
          title: r.title,
          createdAt: r.createdAt.toISOString(),
          updatedAt: r.updatedAt.toISOString(),
        }),
      ),
    };
  });

  app.get('/assistant/conversations/:id', async (request): Promise<AiConversationDetail> => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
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
    const msgs = await db
      .select()
      .from(aiMessages)
      .where(eq(aiMessages.conversationId, conv.id))
      .orderBy(asc(aiMessages.createdAt));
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
        createdAt: m.createdAt.toISOString(),
      })),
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
    let persistedHistory: { role: 'user' | 'assistant'; content: string }[] = [];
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
        .select({ role: aiMessages.role, content: aiMessages.content })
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
    ) => {
      if (!conversationId) return;
      await db.insert(aiMessages).values([
        { conversationId, role: 'user', content: body.message, toolsUsed: [], mode: null },
        { conversationId, role: 'assistant', content: reply, toolsUsed, mode },
      ]);
      await db
        .update(aiConversations)
        .set({ updatedAt: new Date() })
        .where(eq(aiConversations.id, conversationId));
    };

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

    const t = today();
    const classified = classifyAssistantInput(body.message);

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
        ...(ai ? { ai } : {}),
      });
      await persistTurn('ai', action.reply, []);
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
      const fast = await formatFastToolReply(classified.intent, { db, spaceId, today: t });
      await persistTurn('ai', fast.reply, fast.toolsUsed);
      return assistantAskResponseSchema.parse({
        mode: 'ai',
        reply: fast.reply,
        toolsUsed: fast.toolsUsed,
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
    let persistedHistory: { role: 'user' | 'assistant'; content: string }[] = [];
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
        .select({ role: aiMessages.role, content: aiMessages.content })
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
    ) => {
      if (!conversationId) return;
      await db.insert(aiMessages).values([
        { conversationId, role: 'user', content: body.message, toolsUsed: [], mode: null },
        { conversationId, role: 'assistant', content: replyText, toolsUsed, mode },
      ]);
      await db
        .update(aiConversations)
        .set({ updatedAt: new Date() })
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
      await persistTurn(mode, text, toolsUsed);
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

    try {
      if (!ai?.isEnabled()) {
        const text =
          'O assistente financeiro está desativado neste servidor. Todos os relatórios, saldos e projeções continuam funcionando normalmente.';
        sendEvent('delta', { text });
        await finish('disabled', text, []);
        return;
      }

      const t = today();
      const classified = classifyAssistantInput(body.message);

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
          ...(ai ? { ai } : {}),
        });
        sendEvent('delta', { text: action.reply });
        await finish('ai', action.reply, [], action.proposedAction);
        return;
      }

      if (classified.kind === 'fast_tool') {
        sendEvent('status', { phase: 'consulting', label: 'Consultando seus dados…' });
        const fast = await formatFastToolReply(classified.intent, { db, spaceId, today: t });
        sendEvent('delta', { text: fast.reply });
        await finish('ai', fast.reply, fast.toolsUsed);
        return;
      }

      // Caminho LLM otimizado: pré-busca determinística em paralelo (sem round-trip de tool calling).
      sendEvent('status', { phase: 'consulting', label: 'Consultando seus dados…' });
      const ym = yearMonthOf(t);
      const normMsg = normalizeText(body.message);
      const targetYm = /\b(passado|anterior)\b/.test(normMsg) ? addYearMonths(ym, -1) : ym;
      const prefetchNames = classified.toolNames.slice(0, 2);
      const prefetchResults = await Promise.all(
        prefetchNames.map(async (name) => {
          const args: Record<string, unknown> =
            name === 'get_category_spending'
              ? { from: targetYm, to: targetYm, kind: 'expense' }
              : name === 'get_projection'
                ? { months: 6 }
                : name === 'simulate_scenario'
                  ? { label: body.message.slice(0, 60), months: 6 }
                  : {};
          const data = await executeAssistantTool(name, args, { db, spaceId, today: t });
          return { name, label: TOOL_LABELS[name] ?? name, data };
        }),
      );
      const toolsUsed = prefetchResults.map((r) => r.label);
      const contextBlock = prefetchResults
        .map((r) => `[${r.label}]\n${JSON.stringify(r.data)}`)
        .join('\n\n')
        .slice(0, 3500);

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
      if (ai.chatStream) {
        rawText = await ai.chatStream(messages, { maxTokens: 420, numCtx: 2048 }, (chunk) => {
          sendEvent('delta', { text: chunk });
        });
      } else {
        const res = await ai.chatWithTools(messages, [], { maxTokens: 420, numCtx: 2048 });
        rawText = res.content;
        if (rawText) sendEvent('delta', { text: sanitizeAssistantReply(rawText) });
      }

      const finalReply = sanitizeAssistantReply(rawText);
      if (!finalReply) {
        const fallback =
          'O assistente não conseguiu responder agora. Tente novamente em instantes ou consulte diretamente Relatórios e Planejamento.';
        sendEvent('delta', { text: fallback });
        await finish('unavailable', fallback, toolsUsed);
        return;
      }

      await finish('ai', finalReply, toolsUsed);
    } catch {
      const fallback = 'Não foi possível concluir a resposta agora. Tente novamente em instantes.';
      sendEvent('delta', { text: fallback });
      await finish('unavailable', fallback, []);
    }
  });
}
