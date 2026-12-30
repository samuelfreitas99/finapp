import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { aiImportBatches, spaces, users } from '../db/schema';
import { createTempDb, testDatabaseUrl } from '../test/temp-db';
import { purgeOldAiImportBatches } from './retention';

describe.skipIf(!testDatabaseUrl)('purgeOldAiImportBatches (22.1)', () => {
  let drop: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTempDb>>['db'];
  let spaceId: string;

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    db = temp.db;
    const [user] = await db
      .insert(users)
      .values({ name: 'Retenção', email: 'retencao@ex.com' })
      .returning({ id: users.id });
    if (!user) throw new Error('falha ao criar usuário');
    const [space] = await db
      .insert(spaces)
      .values({ name: 'Retenção', type: 'personal', createdBy: user.id })
      .returning({ id: spaces.id });
    if (!space) throw new Error('falha ao criar espaço');
    spaceId = space.id;
  });

  afterAll(async () => {
    await drop?.();
  });

  it('removes batches older than retention window and keeps recent ones', async () => {
    const now = new Date('2026-12-30T05:00:00Z');
    const oldDate = new Date('2026-12-10T05:00:00Z'); // 20 dias atrás
    const recentDate = new Date('2026-12-25T05:00:00Z'); // 5 dias atrás

    const [oldBatch] = await db
      .insert(aiImportBatches)
      .values({ spaceId, status: 'done', createdAt: oldDate })
      .returning({ id: aiImportBatches.id });
    const [recentBatch] = await db
      .insert(aiImportBatches)
      .values({ spaceId, status: 'done', createdAt: recentDate })
      .returning({ id: aiImportBatches.id });

    const purged = await purgeOldAiImportBatches(db, 14, now);
    expect(purged).toBe(1);

    const remaining = await db
      .select({ id: aiImportBatches.id })
      .from(aiImportBatches)
      .where(eq(aiImportBatches.spaceId, spaceId));
    expect(remaining.map((r) => r.id)).toEqual([recentBatch?.id]);
    expect(remaining.map((r) => r.id)).not.toContain(oldBatch?.id);
  });
});
