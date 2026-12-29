import { yearMonthOf } from '@finapp/core';
import {
  aiConversationDetailSchema,
  aiConversationSchema,
  assistantAskBodySchema,
  assistantAskResponseSchema,
  spaceItemParamsSchema,
  type AiConversation,
  type AiConversationDetail,
  type AssistantAskResponse,
} from '@finapp/shared';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AiChatMessage } from '../../ai';
import { aiConversations, aiMessages } from '../../db/schema';
import { notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { loadUserMemories } from '../ai-memory/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { classifyAssistantInput, sanitizeAssistantReply, type FastToolIntent } from './guardrails';
import { ASSISTANT_TOOLS, executeAssistantTool, TOOL_LABELS } from './tools';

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
          `5. Nunca mencione nomes de modelos, servidores, SQL ou nomes internos de ferramentas.` +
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
}
