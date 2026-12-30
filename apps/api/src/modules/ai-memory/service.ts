import type { AiMemoryKind } from '@finapp/shared';
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import { maskSensitiveText, type RedactOptions } from '../../ai';
import type { Db } from '../../db/client';
import { aiMemories, userSettings } from '../../db/schema';

export const MAX_MEMORIES_PER_USER = 50;

function normContent(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export async function loadUserRedactOpts(db: Db, userId: string): Promise<RedactOptions> {
  const [settings] = await db
    .select({ selfIdentifiers: userSettings.selfIdentifiers })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return {
    selfNames: settings?.selfIdentifiers?.names ?? [],
    cpfFragments: settings?.selfIdentifiers?.cpfFragments ?? [],
  };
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
 * mascarando dados sensíveis (incluindo identificadores do titular), evitando duplicidades
 * e aplicando rotação LRU apenas sobre memórias `learned` quando atingir o limite de 50.
 */
export async function recordLearnedMemory(
  db: Db,
  spaceId: string,
  userId: string,
  rawContent: string,
  kind: AiMemoryKind = 'habit',
): Promise<void> {
  const redactOpts = await loadUserRedactOpts(db, userId);
  const content = maskSensitiveText(rawContent, redactOpts).slice(0, 300);
  if (content.length < 5) return;

  await db.transaction(async (tx) => {
    const existing = await tx
      .select({
        id: aiMemories.id,
        content: aiMemories.content,
        source: aiMemories.source,
      })
      .from(aiMemories)
      .where(
        and(
          eq(aiMemories.spaceId, spaceId),
          eq(aiMemories.userId, userId),
          isNull(aiMemories.deletedAt),
        ),
      )
      .orderBy(asc(aiMemories.updatedAt));

    const targetNorm = normContent(content);
    const dup = existing.find((r) => normContent(r.content) === targetNorm);
    if (dup) {
      await tx.update(aiMemories).set({ updatedAt: new Date() }).where(eq(aiMemories.id, dup.id));
      return;
    }

    if (existing.length >= MAX_MEMORIES_PER_USER) {
      const oldestLearned = existing.find((r) => r.source === 'learned');
      if (!oldestLearned) return;
      await tx
        .update(aiMemories)
        .set({ deletedAt: new Date() })
        .where(eq(aiMemories.id, oldestLearned.id));
    }

    await tx.insert(aiMemories).values({
      spaceId,
      userId,
      kind,
      content,
      source: 'learned',
      active: true,
    });
  });
}
