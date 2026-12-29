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
import { ASSISTANT_TOOLS, executeAssistantTool, TOOL_LABELS } from './tools';

const MAX_TOOL_ROUNDS = 4;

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
        'O assistente com IA local está desativado neste servidor. Todos os relatórios, saldos e projeções do FinApp continuam funcionando normalmente.';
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
    const ym = yearMonthOf(t);
    const memories = await loadUserMemories(db, spaceId, userId, 15);
    const memoryBlock = memories.length
      ? `\n\nMemória pessoal deste usuário (respeite estas preferências e hábitos):\n${memories.map((m) => `- ${m}`).join('\n')}`
      : '';
    const historyToSend = persistedHistory.length > 0 ? persistedHistory : body.history;
    const messages: AiChatMessage[] = [
      {
        role: 'system',
        content:
          `Você é o assistente financeiro do FinApp. Hoje é ${t} (mês ${ym}). ` +
          `Responda sempre em português do Brasil, de forma objetiva e útil. ` +
          `REGRAS OBRIGATÓRIAS:\n` +
          `1. Use SEMPRE as ferramentas disponíveis para consultar dados reais antes de citar qualquer valor.\n` +
          `2. Nunca invente números. Se uma informação não estiver nas ferramentas, diga claramente.\n` +
          `3. Deixe explícito o que é confirmado/realizado e o que é previsto/estimado.\n` +
          `4. Você é somente leitura: nunca diga que criou, editou ou excluiu lançamentos.` +
          memoryBlock,
      },
      ...historyToSend.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: body.message },
    ];

    const usedKeys = new Set<string>();
    let finalReply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await ai.chatWithTools(messages, ASSISTANT_TOOLS, { maxTokens: 640 });
      if (!response.content && response.toolCalls.length === 0) {
        const reply =
          'A IA local não respondeu agora. Tente novamente em instantes ou consulte diretamente Relatórios e Planejamento.';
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
        finalReply = response.content.trim();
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
