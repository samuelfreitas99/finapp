import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AiImportSuggestion } from '@finapp/shared';
import { createdAt, id } from './_helpers';
import { spaces } from './spaces';

export interface AiImportBatchResult {
  suggestions: AiImportSuggestion[];
}

/**
 * Lotes assíncronos de sugestão de categoria/natureza pela IA local durante a prévia de
 * importação (Fase 15.4). Nunca grava lançamentos financeiros diretamente.
 */
export const aiImportBatches = pgTable(
  'ai_import_batches',
  {
    id: id(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    status: text('status', { enum: ['pending', 'done', 'failed'] }).notNull(),
    resultJson: jsonb('result_json').$type<AiImportBatchResult>(),
    error: text('error'),
    createdAt: createdAt(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (t) => [
    index('ai_import_batches_space_created_idx').on(t.spaceId, t.createdAt),
    check('ai_import_batches_status_check', sql`${t.status} in ('pending', 'done', 'failed')`),
  ],
);
