import { sql } from 'drizzle-orm';
import { boolean, check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AiImportSuggestion, AssistantProposedAction } from '@finapp/shared';
import { createdAt, deletedAt, id, updatedAt } from './_helpers';
import { users } from './auth';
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

/**
 * Memória e aprendizado individual da IA por `(space_id, user_id)` (Fase 18.1).
 * Isolada por usuário mesmo dentro de espaços compartilhados.
 */
export const aiMemories = pgTable(
  'ai_memories',
  {
    id: id(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: ['preference', 'habit', 'rule_note', 'profile'] }).notNull(),
    content: text('content').notNull(),
    source: text('source', { enum: ['user', 'learned'] }).notNull(),
    active: boolean('active').notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [
    index('ai_memories_space_user_idx').on(t.spaceId, t.userId, t.deletedAt),
    check(
      'ai_memories_kind_check',
      sql`${t.kind} in ('preference', 'habit', 'rule_note', 'profile')`,
    ),
    check('ai_memories_source_check', sql`${t.source} in ('user', 'learned')`),
  ],
);

/** Conversas persistentes com o assistente financeiro por `(space_id, user_id)` (Fase 18.2). */
export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: id(),
    spaceId: uuid('space_id')
      .notNull()
      .references(() => spaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    deletedAt: deletedAt(),
  },
  (t) => [index('ai_conversations_space_user_idx').on(t.spaceId, t.userId, t.updatedAt)],
);

/** Mensagens individuais de uma conversa persistida (Fase 18.2). */
export const aiMessages = pgTable(
  'ai_messages',
  {
    id: id(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    toolsUsed: jsonb('tools_used').$type<string[]>().notNull().default([]),
    mode: text('mode'),
    proposedAction: jsonb('proposed_action').$type<AssistantProposedAction | null>(),
    createdAt: createdAt(),
  },
  (t) => [
    index('ai_messages_conversation_created_idx').on(t.conversationId, t.createdAt),
    check('ai_messages_role_check', sql`${t.role} in ('user', 'assistant')`),
  ],
);
