import type { AiImportSuggestion } from '@finapp/shared';
import { AI_SPECIAL_MOVEMENT_KINDS_LIST } from './constants';
import type {
  AiCategoryOption,
  AiChatMessage,
  AiChatResponse,
  AiImportExample,
  AiImportLineInput,
  AiLogger,
  AiProvider,
  AiToolDefinition,
} from './provider';
import {
  parseRawImportSuggestions,
  parseRawPdfRows,
  rawQuickEntrySchema,
  type RawPdfRow,
  type RawQuickEntry,
} from './schemas';
import { createPriorityQueue, type AiTaskPriority } from './queue';

export interface OllamaProviderOptions {
  url: string;
  model: string;
  timeoutMs: number;
  logger?: AiLogger;
  fetchImpl?: typeof fetch;
}

const DEFAULT_NUM_CTX = 4096;

interface OllamaChatJsonResponse {
  message?: {
    content?: string;
    tool_calls?: {
      function?: {
        name?: string;
        arguments?: Record<string, unknown> | string;
      };
    }[];
  };
}

function parseJsonSafe(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const match = /\{[\s\S]*\}|\[[\s\S]*\]/.exec(trimmed);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

function normalizeName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

/**
 * Cliente HTTP local para o Ollama (`/api/chat` e `/api/tags`).
 * - Sempre usa `think: false` e `num_ctx: 4096` para manter latência previsível e RAM estável em CPU.
 * - Valida toda saída estruturada com Zod e nunca lança exceção que quebre o app quando a IA falha.
 * - Logs nunca incluem descrições bancárias, valores ou respostas financeiras brutas.
 */
export function createOllamaAiProvider(opts: OllamaProviderOptions): AiProvider {
  const baseUrl = opts.url.replace(/\/+$/, '');
  const fetchFn = opts.fetchImpl ?? fetch;
  const log = opts.logger ?? {};
  const queue = createPriorityQueue(1);

  const requestChat = async (
    payload: Record<string, unknown>,
    task: string,
    reqOpts?: { priority?: AiTaskPriority; signal?: AbortSignal },
  ): Promise<OllamaChatJsonResponse | null> => {
    const priority = reqOpts?.priority ?? 'high';
    const externalSignal = reqOpts?.signal;
    try {
      return await queue.enqueue(
        priority,
        async () => {
          const controller = new AbortController();
          const onExternalAbort = () => controller.abort();
          if (externalSignal?.aborted) return null;
          externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
          const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
          const startedAt = Date.now();
          try {
            const res = await fetchFn(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                ...payload,
                model: opts.model,
                stream: false,
                think: false,
                options: {
                  temperature: 0,
                  num_ctx: DEFAULT_NUM_CTX,
                  ...(payload.options as Record<string, unknown> | undefined),
                },
              }),
              signal: controller.signal,
            });
            if (!res.ok) {
              log.warn?.(
                { task, status: res.status, ms: Date.now() - startedAt },
                'ollama respondeu com erro',
              );
              return null;
            }
            const data = (await res.json()) as OllamaChatJsonResponse;
            log.info?.({ task, ms: Date.now() - startedAt }, 'ollama concluído');
            return data;
          } catch (err) {
            const aborted = (err as { name?: string } | null)?.name === 'AbortError';
            log.warn?.(
              { task, aborted, ms: Date.now() - startedAt },
              aborted ? 'ollama excedeu tempo limite' : 'ollama indisponível',
            );
            return null;
          } finally {
            clearTimeout(timer);
            externalSignal?.removeEventListener('abort', onExternalAbort);
          }
        },
        externalSignal,
      );
    } catch {
      return null;
    }
  };

  return {
    provider: 'ollama',
    model: opts.model || null,
    isEnabled: () => Boolean(opts.model.trim()),

    async health(): Promise<boolean> {
      if (!opts.model.trim()) return false;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(5000, opts.timeoutMs));
      try {
        const res = await fetchFn(`${baseUrl}/api/tags`, { signal: controller.signal });
        if (!res.ok) return false;
        const body = (await res.json()) as { models?: { name?: string }[] };
        const names = body.models?.map((m) => m.name ?? '') ?? [];
        return names.some((n) => n === opts.model || n.startsWith(`${opts.model}:`));
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
      }
    },

    async suggestImportLines(
      lines: readonly AiImportLineInput[],
      categories: readonly AiCategoryOption[],
      examples: readonly AiImportExample[],
      callOpts?: { signal?: AbortSignal; userMemories?: readonly string[] },
    ): Promise<AiImportSuggestion[]> {
      if (!lines.length || !opts.model.trim()) return [];
      const labelOf = (c: AiCategoryOption) =>
        c.parentName ? `${c.parentName} › ${c.name}` : c.name;
      const catNames = [...new Set(categories.map(labelOf))];
      const topLevelNames = [
        ...new Set(categories.filter((c) => !c.parentName).map((c) => c.name)),
      ];
      const topLevelByKind: Record<'income' | 'expense', Map<string, AiCategoryOption>> = {
        income: new Map(),
        expense: new Map(),
      };
      const catByKind: Record<'income' | 'expense', Map<string, AiCategoryOption>> = {
        income: new Map(),
        expense: new Map(),
      };
      for (const c of categories) {
        if (!c.parentName) {
          topLevelByKind[c.kind].set(normalizeName(c.name), c);
        }
        catByKind[c.kind].set(normalizeName(labelOf(c)), c);
        if (c.parentName) {
          catByKind[c.kind].set(normalizeName(`${c.parentName} > ${c.name}`), c);
        }
      }
      for (const c of categories) {
        const plainKey = normalizeName(c.name);
        if (!catByKind[c.kind].has(plainKey)) catByKind[c.kind].set(plainKey, c);
      }
      const lineById = new Map(lines.map((l) => [l.id, l]));

      const format = {
        type: 'object',
        properties: {
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                category: { type: ['string', 'null'] },
                suggestedNewCategory: { type: ['string', 'null'] },
                suggestedParentCategory: { type: ['string', 'null'] },
                specialKind: {
                  type: ['string', 'null'],
                  enum: [...AI_SPECIAL_MOVEMENT_KINDS_LIST, null],
                },
                confidence: { type: 'number' },
                reason: { type: 'string' },
              },
              required: ['id', 'confidence', 'reason'],
            },
          },
        },
        required: ['items'],
      };

      const examplesBlock = examples.length
        ? `\nExemplos recentes já categorizados:\n${examples
            .slice(0, 30)
            .map(
              (e) =>
                `- "${e.description}" (${e.type === 'income' ? 'entrada' : 'saída'}) → ${e.categoryName}`,
            )
            .join('\n')}`
        : '';

      const memoriesBlock = callOpts?.userMemories?.length
        ? `\n<preferencias_do_usuario>\n${callOpts.userMemories
            .slice(0, 15)
            .map((m) => `- ${m}`)
            .join('\n')}\n</preferencias_do_usuario>`
        : '';

      const res = await requestChat(
        {
          format,
          options: { num_predict: 1024 },
          messages: [
            {
              role: 'system',
              content:
                `Você é um classificador financeiro brasileiro. O app usa categorias principais e subcategorias no formato "Categoria › Subcategoria". ` +
                `Para cada lançamento, escolha preferencialmente uma opção EXATA da lista [${catNames.join(', ')}]. ` +
                `Somente se NENHUMA opção da lista servir bem (e for receita/despesa real, não transferência nem empréstimo), ` +
                `deixe category como null, sugira um nome curto em português (1 a 3 palavras) em suggestedNewCategory e, ` +
                `se fizer sentido como subcategoria de uma categoria principal existente [${topLevelNames.join(', ')}], ` +
                `informe o nome EXATO dessa categoria principal em suggestedParentCategory (caso contrário, null). ` +
                `Identifique specialKind quando não for receita/despesa comum: ` +
                `own_transfer (transferência entre contas próprias), loan_given (empréstimo concedido), ` +
                `loan_received (empréstimo recebido), loan_repayment_received (devolução recebida de empréstimo), ` +
                `loan_repayment_paid (pagamento de empréstimo), reimbursement (reembolso de gasto), ` +
                `refund (estorno de compra), third_party_transit (dinheiro de terceiro em trânsito para pagar conta dele), ` +
                `income (receita real) ou expense (despesa real). ` +
                `Preencha reason com 1 frase curta em português do Brasil. Retorne apenas JSON.${examplesBlock}${memoriesBlock}`,
            },
            {
              role: 'user',
              content: JSON.stringify(
                lines.map((l) => ({
                  id: l.id,
                  date: l.date,
                  signal: l.type === 'income' ? 'entrada' : 'saida',
                  amountReais: (l.amount / 100).toFixed(2),
                  description: l.description,
                })),
              ),
            },
          ],
        },
        'suggestImportLines',
        { priority: 'low', ...(callOpts?.signal ? { signal: callOpts.signal } : {}) },
      );
      if (!res?.message?.content) return [];
      const items = parseRawImportSuggestions(parseJsonSafe(res.message.content));
      if (items.length === 0) {
        log.warn?.({ task: 'suggestImportLines' }, 'resposta JSON da IA inválida');
        return [];
      }

      const suggestions: AiImportSuggestion[] = [];
      for (const item of items) {
        const line = lineById.get(item.id);
        if (!line) continue;
        const catMap = catByKind[line.type];
        const topMap = topLevelByKind[line.type];
        const rawSuggestedNew = item.suggestedNewCategory?.trim() || null;
        const rawSuggestedParent = item.suggestedParentCategory?.trim() || null;
        const matchedCat =
          (item.category ? catMap.get(normalizeName(item.category)) : undefined) ??
          (rawSuggestedNew && rawSuggestedParent
            ? catMap.get(normalizeName(`${rawSuggestedParent} › ${rawSuggestedNew}`))
            : undefined) ??
          (rawSuggestedNew ? catMap.get(normalizeName(rawSuggestedNew)) : undefined);
        const isRegularKind =
          !item.specialKind || item.specialKind === 'income' || item.specialKind === 'expense';
        const suggestedNewCategory =
          !matchedCat && isRegularKind && rawSuggestedNew ? rawSuggestedNew.slice(0, 40) : null;
        const resolvedParent =
          suggestedNewCategory && rawSuggestedParent
            ? topMap.get(normalizeName(rawSuggestedParent))
            : undefined;
        suggestions.push({
          importKey: item.id,
          categoryId: matchedCat?.id ?? null,
          categoryName: matchedCat ? labelOf(matchedCat) : null,
          suggestedNewCategory,
          suggestedParentCategory: resolvedParent?.name ?? null,
          specialKind: item.specialKind ?? null,
          confidence: Math.max(0, Math.min(1, item.confidence)),
          reason: item.reason.slice(0, 240),
        });
      }
      return suggestions;
    },

    async parseQuickEntry(text, context): Promise<RawQuickEntry | null> {
      if (!text.trim() || !opts.model.trim()) return null;
      const format = {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: [
              'expense',
              'income',
              'transfer',
              'loan_given',
              'loan_received',
              'reimbursement',
              'third_party',
            ],
          },
          amountCents: { type: ['integer', 'null'] },
          description: { type: ['string', 'null'] },
          date: { type: ['string', 'null'] },
          accountHint: { type: ['string', 'null'] },
          toAccountHint: { type: ['string', 'null'] },
          cardHint: { type: ['string', 'null'] },
          categoryHint: { type: ['string', 'null'] },
          contactHint: { type: ['string', 'null'] },
          installments: { type: ['integer', 'null'] },
          confidence: { type: 'number' },
        },
        required: ['kind', 'confidence'],
      };

      const res = await requestChat(
        {
          format,
          options: { num_predict: 320 },
          messages: [
            {
              role: 'system',
              content:
                `Extraia os campos de um lançamento financeiro em português do Brasil. Hoje é ${context.today}. ` +
                `kind: expense (gastei/paguei compra ou conta), income (recebi salário/venda), ` +
                `transfer (transferi entre minhas próprias contas), loan_given (emprestei dinheiro a alguém), ` +
                `loan_received (peguei emprestado de alguém), reimbursement (reembolso recebido de compra), ` +
                `third_party (dinheiro de terceiro para pagar conta dele). ` +
                `amountCents em centavos inteiros (R$ 52,90 = 5290). date em YYYY-MM-DD. ` +
                `Contas: [${context.accounts.join(', ')}]. Cartões: [${context.cards.join(', ')}]. ` +
                `Categorias: [${context.categories.join(', ')}]. Contatos: [${context.contacts.join(', ')}].`,
            },
            { role: 'user', content: text.slice(0, 400) },
          ],
        },
        'parseQuickEntry',
      );
      if (!res?.message?.content) return null;
      const parsed = rawQuickEntrySchema.safeParse(parseJsonSafe(res.message.content));
      if (!parsed.success) {
        log.warn?.({ task: 'parseQuickEntry' }, 'resposta JSON da IA inválida');
        return null;
      }
      return parsed.data;
    },

    async parseReceiptImage(imageBase64, context): Promise<RawQuickEntry | null> {
      const cleanBase64 = imageBase64
        .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
        .replace(/\s+/g, '');
      if (!cleanBase64 || !opts.model.trim()) return null;
      const format = {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: [
              'expense',
              'income',
              'transfer',
              'loan_given',
              'loan_received',
              'reimbursement',
              'third_party',
            ],
          },
          amountCents: { type: ['integer', 'null'] },
          description: { type: ['string', 'null'] },
          date: { type: ['string', 'null'] },
          accountHint: { type: ['string', 'null'] },
          toAccountHint: { type: ['string', 'null'] },
          cardHint: { type: ['string', 'null'] },
          categoryHint: { type: ['string', 'null'] },
          contactHint: { type: ['string', 'null'] },
          installments: { type: ['integer', 'null'] },
          confidence: { type: 'number' },
        },
        required: ['kind', 'confidence'],
      };

      const res = await requestChat(
        {
          format,
          options: { num_predict: 320 },
          messages: [
            {
              role: 'system',
              content:
                `Você lê comprovantes Pix e cupons fiscais brasileiros em imagem. Hoje é ${context.today}. ` +
                `Extraia apenas dados claramente visíveis (nunca invente valores). ` +
                `kind: expense (pagamento/compra), income (recebimento), transfer (entre contas próprias), ` +
                `reimbursement (reembolso), third_party (dinheiro de terceiro em trânsito), ` +
                `loan_given (empréstimo concedido) ou loan_received (empréstimo recebido). ` +
                `amountCents em centavos inteiros (R$ 47,50 = 4750). date em YYYY-MM-DD (ou null se ilegível). ` +
                `description curta com estabelecimento/recebedor. ` +
                `Contas: [${context.accounts.join(', ')}]. Cartões: [${context.cards.join(', ')}]. ` +
                `Categorias: [${context.categories.join(', ')}]. Contatos: [${context.contacts.join(', ')}].`,
            },
            {
              role: 'user',
              content: 'Extraia os dados financeiros deste comprovante ou cupom.',
              images: [cleanBase64],
            },
          ],
        },
        'parseReceiptImage',
      );
      if (!res?.message?.content) return null;
      const parsed = rawQuickEntrySchema.safeParse(parseJsonSafe(res.message.content));
      if (!parsed.success) {
        log.warn?.({ task: 'parseReceiptImage' }, 'resposta JSON da IA inválida');
        return null;
      }
      return parsed.data;
    },

    async chatWithTools(
      messages: readonly AiChatMessage[],
      tools: readonly AiToolDefinition[],
      chatOpts?: { maxTokens?: number; numCtx?: number },
    ): Promise<AiChatResponse> {
      if (!opts.model.trim()) return { content: '', toolCalls: [] };
      const ollamaTools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      const res = await requestChat(
        {
          messages,
          ...(ollamaTools.length ? { tools: ollamaTools } : {}),
          options: {
            num_predict: chatOpts?.maxTokens ?? 768,
            num_ctx: chatOpts?.numCtx ?? DEFAULT_NUM_CTX,
          },
        },
        'chatWithTools',
      );
      if (!res?.message) return { content: '', toolCalls: [] };
      const toolCalls = (res.message.tool_calls ?? [])
        .map((tc) => {
          const name = tc.function?.name;
          if (!name) return null;
          let args: Record<string, unknown> = {};
          const rawArgs = tc.function?.arguments;
          if (typeof rawArgs === 'string') {
            const parsedArgs = parseJsonSafe(rawArgs);
            if (parsedArgs && typeof parsedArgs === 'object' && !Array.isArray(parsedArgs)) {
              args = parsedArgs as Record<string, unknown>;
            }
          } else if (rawArgs && typeof rawArgs === 'object') {
            args = rawArgs;
          }
          return { name, arguments: args };
        })
        .filter((x): x is { name: string; arguments: Record<string, unknown> } => x !== null);
      return {
        content: res.message.content ?? '',
        toolCalls,
      };
    },

    async chatStream(
      messages: readonly AiChatMessage[],
      chatOpts?: { maxTokens?: number; numCtx?: number },
      onDelta?: (chunk: string) => void,
    ): Promise<string> {
      if (!opts.model.trim()) return '';
      return queue.enqueue('high', async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
        const startedAt = Date.now();
        try {
          const res = await fetchFn(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              model: opts.model,
              stream: true,
              think: false,
              messages,
              options: {
                temperature: 0,
                num_ctx: chatOpts?.numCtx ?? DEFAULT_NUM_CTX,
                num_predict: chatOpts?.maxTokens ?? 420,
              },
            }),
            signal: controller.signal,
          });
          if (!res.ok || !res.body) {
            log.warn?.(
              { task: 'chatStream', status: res.status, ms: Date.now() - startedAt },
              'ollama stream respondeu com erro',
            );
            return '';
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let full = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line) continue;
              const parsed = parseJsonSafe(line) as { message?: { content?: string } } | null;
              const delta = parsed?.message?.content;
              if (delta) {
                full += delta;
                onDelta?.(delta);
              }
            }
          }
          if (buffer.trim()) {
            const parsed = parseJsonSafe(buffer.trim()) as {
              message?: { content?: string };
            } | null;
            const delta = parsed?.message?.content;
            if (delta) {
              full += delta;
              onDelta?.(delta);
            }
          }
          log.info?.({ task: 'chatStream', ms: Date.now() - startedAt }, 'ollama stream concluído');
          return full;
        } catch (err) {
          const aborted = (err as { name?: string } | null)?.name === 'AbortError';
          log.warn?.(
            { task: 'chatStream', aborted, ms: Date.now() - startedAt },
            aborted ? 'ollama stream excedeu tempo limite' : 'ollama stream indisponível',
          );
          return '';
        } finally {
          clearTimeout(timer);
        }
      });
    },

    async extractPdfRows(text: string): Promise<RawPdfRow[]> {
      if (!text.trim() || !opts.model.trim()) return [];
      const format = {
        type: 'object',
        properties: {
          rows: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string' },
                description: { type: 'string' },
                signedAmountCents: { type: 'integer' },
              },
              required: ['date', 'description', 'signedAmountCents'],
            },
          },
        },
        required: ['rows'],
      };
      const res = await requestChat(
        {
          format,
          options: { num_predict: 1536 },
          messages: [
            {
              role: 'system',
              content:
                'Extraia as linhas de movimentação de um texto de extrato bancário brasileiro. ' +
                'Ignore cabeçalhos, rodapés e saldo final. date em YYYY-MM-DD. ' +
                'signedAmountCents em centavos inteiros (negativo para saída/compra, positivo para entrada/crédito). ' +
                'Se não houver lançamentos confiáveis, retorne {"rows": []}.',
            },
            { role: 'user', content: text.slice(0, 6000) },
          ],
        },
        'extractPdfRows',
      );
      if (!res?.message?.content) return [];
      const rows = parseRawPdfRows(parseJsonSafe(res.message.content));
      if (rows.length === 0) {
        log.warn?.({ task: 'extractPdfRows' }, 'resposta JSON da IA sem lançamentos válidos');
      }
      return rows;
    },

    async extractPdfImageRows(
      imagesBase64: readonly string[],
      imgOpts: { referenceYear: number; isCard: boolean },
    ): Promise<RawPdfRow[]> {
      if (!imagesBase64.length || !opts.model.trim()) return [];
      const format = {
        type: 'object',
        properties: {
          rows: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                date: { type: 'string' },
                description: { type: 'string' },
                signedAmountCents: { type: 'integer' },
              },
              required: ['date', 'description', 'signedAmountCents'],
            },
          },
        },
        required: ['rows'],
      };
      const allRows: RawPdfRow[] = [];
      for (const rawImg of imagesBase64.slice(0, 3)) {
        const clean = rawImg
          .replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '')
          .replace(/\s+/g, '');
        if (!clean) continue;
        const kindLabel = imgOpts.isCard ? 'fatura de cartão de crédito' : 'extrato bancário';
        const res = await requestChat(
          {
            format,
            options: { num_predict: 1200, num_ctx: DEFAULT_NUM_CTX },
            messages: [
              {
                role: 'system',
                content:
                  `Você lê imagens de ${kindLabel} brasileiro (ano de referência: ${imgOpts.referenceYear}). ` +
                  'Extraia cada linha real de movimentação visível. ' +
                  'Ignore cabeçalhos, rodapés, totais e linhas de saldo (SALDO ANTERIOR, SALDO DO DIA, SALDO ATUAL, TOTAL). ' +
                  'date em YYYY-MM-DD (se o ano não aparecer, use o ano de referência). ' +
                  'description curta e fiel ao texto da linha. ' +
                  'signedAmountCents em centavos inteiros: NEGATIVO para saída/débito/compra/D e POSITIVO para entrada/crédito/estorno/C. ' +
                  'Se não houver lançamentos legíveis, retorne {"rows": []}.',
              },
              {
                role: 'user',
                content: 'Extraia os lançamentos financeiros visíveis nesta imagem.',
                images: [clean],
              },
            ],
          },
          'extractPdfImageRows',
        );
        if (!res?.message?.content) continue;
        const rows = parseRawPdfRows(parseJsonSafe(res.message.content));
        if (rows.length === 0) {
          log.warn?.(
            { task: 'extractPdfImageRows' },
            'resposta JSON da IA sem lançamentos válidos',
          );
          continue;
        }
        allRows.push(...rows);
      }
      return allRows;
    },

    async summarizeInsights(summaryData: Record<string, unknown>): Promise<string | null> {
      if (!opts.model.trim()) return null;
      const res = await requestChat(
        {
          options: { num_predict: 260 },
          messages: [
            {
              role: 'system',
              content:
                'Você é um assistente financeiro pessoal brasileiro. Escreva um resumo objetivo em até 4 frases ' +
                'com base APENAS nos números fornecidos. Não invente valores e deixe claro o que é estimativa.',
            },
            { role: 'user', content: JSON.stringify(summaryData).slice(0, 4000) },
          ],
        },
        'summarizeInsights',
        { priority: 'low' },
      );
      const text = res?.message?.content?.trim();
      return text || null;
    },
  };
}
