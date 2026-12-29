import {
  aiMemorySchema,
  createAiMemoryBodySchema,
  spaceItemParamsSchema,
  updateAiMemoryBodySchema,
  type AiMemory,
} from '@finapp/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { aiMemories } from '../../db/schema';
import { notFound } from '../../http/errors';
import { currentUser } from '../../plugins/auth';
import { spaceIdOf, type SpaceContext } from '../spaces/scope';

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
    const [row] = await db
      .insert(aiMemories)
      .values({
        spaceId,
        userId,
        kind: body.kind,
        content: body.content,
        source: 'user',
        active: true,
      })
      .returning();
    if (!row) throw new Error('falha ao criar memória');
    return reply.code(201).send(toDto(row));
  });

  app.patch('/ai/memories/:id', async (request) => {
    const { spaceId, id } = spaceItemParamsSchema.parse(request.params);
    const userId = currentUser(request).id;
    const body = updateAiMemoryBodySchema.parse(request.body ?? {});
    const [row] = await db
      .update(aiMemories)
      .set({ ...body, updatedAt: new Date() })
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
