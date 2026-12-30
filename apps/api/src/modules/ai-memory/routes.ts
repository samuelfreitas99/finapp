import {
  aiMemorySchema,
  createAiMemoryBodySchema,
  spaceItemParamsSchema,
  updateAiMemoryBodySchema,
  type AiMemory,
} from '@finapp/shared';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { maskSensitiveText } from '../../ai';
import { aiMemories } from '../../db/schema';
import { badRequest, notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';
import { loadUserRedactOpts, MAX_MEMORIES_PER_USER } from './service';

function toDto(row: typeof aiMemories.$inferSelect): AiMemory {
  return aiMemorySchema.parse({
    id: row.id,
    kind: row.kind,
    content: row.content,
    source: row.source,
    active: row.active,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  });
}

/**
 * Memória e aprendizado individual da IA por `(space_id, user_id)` (18.1).
 * Mesmo em espaços compartilhados, cada pessoa controla apenas a própria memória.
 */
export function aiMemoryRoutes(app: FastifyInstance, { db }: SpaceContext) {
  app.get('/ai/memories', async (request) => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const rows = await db
      .select()
      .from(aiMemories)
      .where(
        and(
          eq(aiMemories.spaceId, spaceId),
          eq(aiMemories.userId, userId),
          isNull(aiMemories.deletedAt),
        ),
      )
      .orderBy(desc(aiMemories.updatedAt))
      .limit(50);
    return { items: rows.map(toDto) };
  });

  app.post('/ai/memories', async (request, reply) => {
    const spaceId = spaceIdOf(request);
    const userId = currentUser(request).id;
    const body = createAiMemoryBodySchema.parse(request.body ?? {});
    const redactOpts = await loadUserRedactOpts(db, userId);
    const safeContent = maskSensitiveText(body.content, redactOpts).slice(0, 300);
    if (safeContent.length < 3) {
      throw badRequest('invalid_memory', 'Informe um texto válido com ao menos 3 caracteres.');
    }

    const row = await db.transaction(async (tx) => {
      const existing = await tx
        .select({ id: aiMemories.id, source: aiMemories.source })
        .from(aiMemories)
        .where(
          and(
            eq(aiMemories.spaceId, spaceId),
            eq(aiMemories.userId, userId),
            isNull(aiMemories.deletedAt),
          ),
        )
        .orderBy(asc(aiMemories.updatedAt));

      if (existing.length >= MAX_MEMORIES_PER_USER) {
        const oldestLearned = existing.find((r) => r.source === 'learned');
        if (!oldestLearned) {
          throw badRequest(
            'memory_limit',
            'Limite de 50 memórias atingido. Remova alguma antes de adicionar outra.',
          );
        }
        await tx
          .update(aiMemories)
          .set({ deletedAt: new Date() })
          .where(eq(aiMemories.id, oldestLearned.id));
      }

      const [inserted] = await tx
        .insert(aiMemories)
        .values({
          spaceId,
          userId,
          kind: body.kind,
          content: safeContent,
          source: 'user',
          active: true,
        })
        .returning();
      return inserted;
    });
    if (!row) throw new Error('falha ao criar memória');
    return reply.code(201).send(toDto(row));
  });

  app.patch('/ai/memories/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
    const body = updateAiMemoryBodySchema.parse(request.body ?? {});
    let safeContent: string | undefined;
    if (body.content !== undefined) {
      const redactOpts = await loadUserRedactOpts(db, userId);
      safeContent = maskSensitiveText(body.content, redactOpts).slice(0, 300);
      if (safeContent.length < 3) {
        throw badRequest('invalid_memory', 'Informe um texto válido com ao menos 3 caracteres.');
      }
    }
    const [row] = await db
      .update(aiMemories)
      .set({
        ...(body.kind !== undefined ? { kind: body.kind } : {}),
        ...(body.active !== undefined ? { active: body.active } : {}),
        ...(safeContent !== undefined ? { content: safeContent } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(aiMemories.id, id),
          eq(aiMemories.spaceId, spaceId),
          eq(aiMemories.userId, userId),
          isNull(aiMemories.deletedAt),
        ),
      )
      .returning();
    if (!row) throw notFound('Memória');
    return toDto(row);
  });

  app.delete('/ai/memories/:id', async (request, reply) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
    const [row] = await db
      .update(aiMemories)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(aiMemories.id, id),
          eq(aiMemories.spaceId, spaceId),
          eq(aiMemories.userId, userId),
          isNull(aiMemories.deletedAt),
        ),
      )
      .returning({ id: aiMemories.id });
    if (!row) throw notFound('Memória');
    return reply.code(204).send();
  });
}
