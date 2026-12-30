import type { AiImportSuggestion } from '@finapp/shared';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { maskSensitiveText, type AiImportLineInput, type AiProvider } from '../ai';
import type { Db } from '../db/client';
import { aiImportBatches, categories, transactions, userSettings } from '../db/schema';
import { loadUserMemories } from '../modules/ai-memory/service';

/** Máximo de linhas desconhecidas enviadas à IA por importação. */
export const AI_IMPORT_MAX_LINES = 100;
/** Pacote de linhas por chamada ao Ollama (medido em 37,5 s/10 linhas no i5-12400). */
export const AI_IMPORT_CHUNK_SIZE = 10;

/** Controladores ativos por `(spaceId:userId)` para abortar lotes substituídos por nova prévia. */
const activeImportBatches = new Map<string, AbortController>();

export interface AiImportJobPayload {
  batchId: string;
  spaceId: string;
  userId: string;
  lines: AiImportLineInput[];
}

/**
 * Processa em segundo plano as linhas desconhecidas de uma prévia de importação.
 * Mascara PII (CPF/CNPJ/Pix/titular), envia até 30 exemplos recentes do espaço
 * e processa em pacotes de 10 linhas. Nunca altera lançamentos financeiros.
 */
export async function processAiImportBatch(
  db: Db,
  ai: AiProvider,
  payload: AiImportJobPayload,
): Promise<AiImportSuggestion[]> {
  try {
    if (!ai.isEnabled() || payload.lines.length === 0) {
      await db
        .update(aiImportBatches)
        .set({ status: 'done', resultJson: { suggestions: [] }, completedAt: new Date() })
        .where(
          and(
            eq(aiImportBatches.id, payload.batchId),
            eq(aiImportBatches.spaceId, payload.spaceId),
          ),
        );
      return [];
    }

    const [catRows, exampleRows, settingsRows, userMemories] = await Promise.all([
      db
        .select({
          id: categories.id,
          name: categories.name,
          kind: categories.kind,
          parentId: categories.parentId,
        })
        .from(categories)
        .where(
          and(
            eq(categories.spaceId, payload.spaceId),
            eq(categories.isSystem, false),
            isNull(categories.deletedAt),
            isNull(categories.archivedAt),
          ),
        ),
      db
        .select({
          description: transactions.description,
          type: transactions.type,
          categoryName: categories.name,
          categoryParentId: categories.parentId,
        })
        .from(transactions)
        .innerJoin(categories, eq(categories.id, transactions.categoryId))
        .where(
          and(
            eq(transactions.spaceId, payload.spaceId),
            isNull(transactions.deletedAt),
            isNotNull(transactions.categoryId),
            eq(categories.isSystem, false),
            eq(transactions.status, 'settled'),
          ),
        )
        .orderBy(desc(transactions.date))
        .limit(30),
      db
        .select({ selfIdentifiers: userSettings.selfIdentifiers })
        .from(userSettings)
        .where(eq(userSettings.userId, payload.userId))
        .limit(1),
      loadUserMemories(db, payload.spaceId, payload.userId, 10),
    ]);

    const parentNameById = new Map(catRows.filter((c) => !c.parentId).map((c) => [c.id, c.name]));
    const catOptions = catRows.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      parentName: c.parentId ? (parentNameById.get(c.parentId) ?? null) : null,
    }));

    const redactOpts = {
      selfNames: settingsRows[0]?.selfIdentifiers?.names ?? [],
      cpfFragments: settingsRows[0]?.selfIdentifiers?.cpfFragments ?? [],
    };
    const examples = [
      ...exampleRows
        .filter((e) => e.type === 'income' || e.type === 'expense')
        .map((e) => {
          const parentName = e.categoryParentId
            ? parentNameById.get(e.categoryParentId)
            : undefined;
          return {
            description: maskSensitiveText(e.description, redactOpts),
            type: e.type as 'income' | 'expense',
            categoryName: parentName ? `${parentName} › ${e.categoryName}` : e.categoryName,
          };
        }),
      ...userMemories.map((m) => ({
        description: `[Nota do perfil] ${maskSensitiveText(m, redactOpts)}`,
        type: 'expense' as const,
        categoryName: 'Preferência pessoal',
      })),
    ];

    const maskedLines = payload.lines.slice(0, AI_IMPORT_MAX_LINES).map((l) => ({
      ...l,
      description: maskSensitiveText(l.description, redactOpts),
    }));

    const batchKey = `${payload.spaceId}:${payload.userId}`;
    const prevController = activeImportBatches.get(batchKey);
    if (prevController) prevController.abort();
    const controller = new AbortController();
    activeImportBatches.set(batchKey, controller);

    const suggestions: AiImportSuggestion[] = [];
    try {
      for (let i = 0; i < maskedLines.length; i += AI_IMPORT_CHUNK_SIZE) {
        if (controller.signal.aborted) break;
        const chunk = maskedLines.slice(i, i + AI_IMPORT_CHUNK_SIZE);
        const chunkSuggestions = await ai.suggestImportLines(chunk, catOptions, examples, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) break;
        suggestions.push(...chunkSuggestions);
      }
    } finally {
      if (activeImportBatches.get(batchKey) === controller) {
        activeImportBatches.delete(batchKey);
      }
    }

    if (controller.signal.aborted) {
      await db
        .update(aiImportBatches)
        .set({
          status: 'failed',
          error: 'Cancelado por nova importação',
          completedAt: new Date(),
        })
        .where(
          and(
            eq(aiImportBatches.id, payload.batchId),
            eq(aiImportBatches.spaceId, payload.spaceId),
          ),
        );
      return [];
    }

    await db
      .update(aiImportBatches)
      .set({ status: 'done', resultJson: { suggestions }, completedAt: new Date() })
      .where(
        and(eq(aiImportBatches.id, payload.batchId), eq(aiImportBatches.spaceId, payload.spaceId)),
      );
    return suggestions;
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 200) : 'erro desconhecido';
    try {
      await db
        .update(aiImportBatches)
        .set({ status: 'failed', error: message, completedAt: new Date() })
        .where(
          and(
            eq(aiImportBatches.id, payload.batchId),
            eq(aiImportBatches.spaceId, payload.spaceId),
          ),
        );
    } catch {
      // Ignora erro de gravação se o pool já estiver encerrando.
    }
    return [];
  }
}
