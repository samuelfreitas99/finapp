import { yearMonthOf } from '@finapp/core';
import {
  assistantAskBodySchema,
  assistantAskResponseSchema,
  type AssistantAskResponse,
} from '@finapp/shared';
import type { FastifyInstance } from 'fastify';
import type { AiChatMessage } from '../../ai';
import { currentUser } from '../../plugins/auth';
import { loadUserMemories } from '../ai-memory/service';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { ASSISTANT_TOOLS, executeAssistantTool, TOOL_LABELS } from './tools';

const MAX_TOOL_ROUNDS = 4;

/**
 * Assistente financeiro conversacional com ferramentas controladas somente-leitura (15.7).
 * A IA nunca executa SQL arbitrário nem altera dados; todo cálculo vem do backend determinístico.
 */
export function assistantRoutes(app: FastifyInstance, { db, today, ai }: SpaceContext) {
  app.post('/assistant/ask', async (request): Promise<AssistantAskResponse> => {
    const spaceId = spaceIdOf(request);
    const body = assistantAskBodySchema.parse(request.body ?? {});
    const generatedAt = new Date().toISOString();

    if (!ai?.isEnabled()) {
      return assistantAskResponseSchema.parse({
        mode: 'disabled',
        reply:
          'O assistente com IA local está desativado neste servidor. Todos os relatórios, saldos e projeções do FinApp continuam funcionando normalmente.',
        toolsUsed: [],
        generatedAt,
      });
    }

    const t = today();
    const ym = yearMonthOf(t);
    const userId = currentUser(request).id;
    const memories = await loadUserMemories(db, spaceId, userId, 15);
    const memoryBlock = memories.length
      ? `\n\nMemória pessoal deste usuário (respeite estas preferências e hábitos):\n${memories.map((m) => `- ${m}`).join('\n')}`
      : '';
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
      ...body.history.map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content: body.message },
    ];

    const usedKeys = new Set<string>();
    let finalReply = '';

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const response = await ai.chatWithTools(messages, ASSISTANT_TOOLS, { maxTokens: 640 });
      if (!response.content && response.toolCalls.length === 0) {
        return assistantAskResponseSchema.parse({
          mode: 'unavailable',
          reply:
            'A IA local não respondeu agora. Tente novamente em instantes ou consulte diretamente Relatórios e Planejamento.',
          toolsUsed: [...usedKeys].map((k) => TOOL_LABELS[k] ?? k),
          generatedAt,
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

    if (!finalReply) {
      return assistantAskResponseSchema.parse({
        mode: 'unavailable',
        reply: 'Não consegui concluir a explicação agora. Tente reformular a pergunta.',
        toolsUsed: [...usedKeys].map((k) => TOOL_LABELS[k] ?? k),
        generatedAt,
      });
    }

    return assistantAskResponseSchema.parse({
      mode: 'ai',
      reply: finalReply,
      toolsUsed: [...usedKeys].map((k) => TOOL_LABELS[k] ?? k),
      generatedAt,
    });
  });
}
