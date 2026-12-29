import type { AiMemoryKind } from '@finapp/shared';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { maskSensitiveText } from '../../ai';
import type { Db } from '../../db/client';
import { aiMemories } from '../../db/schema';

const MAX_MEMORIES_PER_USER = 50;

function normContent(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Carrega até 20 memórias ativas do usuário neste espaço (isolamento por `(spaceId, userId)`). */
export async function loadUserMemories(
  db: Db,
  spaceId: string,
  userId: string,
  limit = 20,
): Promise<string[]> {
  const rows = await db
    .select({ content: aiMemories.content })
    .from(aiMemories)
    .where(
      and(
        eq(aiMemories.spaceId, spaceId),
        eq(aiMemories.userId, userId),
        eq(aiMemories.active, true),
        isNull(aiMemories.deletedAt),
      ),
    )
    .orderBy(desc(aiMemories.updatedAt))
    .limit(limit);
  return rows.map((r) => r.content);
}

/**
 * Grava uma memória aprendida a partir de uma confirmação/correção do próprio usuário,
 * mascarando dados sensíveis e evitando duplicidades. Nunca excede o limite do perfil.
 */
export async function recordLearnedMemory(
  db: Db,
  spaceId: string,
  userId: string,
  rawContent: string,
  kind: AiMemoryKind = 'habit',
): Promise<void> {
  const content = maskSensitiveText(rawContent).slice(0, 300);
  if (content.length < 5) return;

  const existing = await db
    .select({ id: aiMemories.id, content: aiMemories.content })
    .from(aiMemories)
    .where(
      and(
        eq(aiMemories.spaceId, spaceId),
        eq(aiMemories.userId, userId),
        isNull(aiMemories.deletedAt),
      ),
    );
  if (existing.length >= MAX_MEMORIES_PER_USER) return;
  const targetNorm = normContent(content);
  if (existing.some((r) => normContent(r.content) === targetNorm)) return;

  await db.insert(aiMemories).values({
    spaceId,
    userId,
    kind,
    content,
    source: 'learned',
    active: true,
  });
}
