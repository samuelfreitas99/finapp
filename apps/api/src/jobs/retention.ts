import { lt } from 'drizzle-orm';
import type { Db } from '../db/client';
import { aiImportBatches } from '../db/schema';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Remove lotes antigos de sugestões temporárias de importação (`ai_import_batches`).
 * Não apaga nenhum dado financeiro — apenas cache efêmero de prévias.
 */
export async function purgeOldAiImportBatches(
  db: Db,
  olderThanDays = 14,
  now = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - olderThanDays * DAY_MS);
  const removed = await db
    .delete(aiImportBatches)
    .where(lt(aiImportBatches.createdAt, cutoff))
    .returning({ id: aiImportBatches.id });
  return removed.length;
}
