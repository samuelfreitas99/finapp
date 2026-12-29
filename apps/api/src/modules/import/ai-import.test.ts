import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiProvider } from '../../ai';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { processAiImportBatch } from '../../jobs/ai-import';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('AI-assisted import suggestions (15.4)', () => {
  let drop: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTempDb>>['db'];
  let app: ReturnType<typeof buildApp>;
  let cookieA: string;
  let spaceA: string;
  let cookieB: string;
  let accountA: string;
  let marketCatId: string;
  const suggestSpy = vi.fn<AiProvider['suggestImportLines']>();

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    db = temp.db;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    const fakeAi: AiProvider = {
      provider: 'ollama',
      model: 'qwen3.5:4b',
      isEnabled: () => true,
      health: async () => true,
      suggestImportLines: suggestSpy,
      parseQuickEntry: async () => null,
      parseReceiptImage: async () => null,
      chatWithTools: async () => ({ content: '', toolCalls: [] }),
      extractPdfRows: async () => [],
      summarizeInsights: async () => null,
    };
    app = buildApp({
      db: temp.db,
      auth,
      appUrl,
      today: () => '2026-12-20',
      ai: fakeAi,
      enqueueAiImport: async (payload) => {
        await processAiImportBatch(temp.db, fakeAi, payload);
      },
    });

    const signup = async (email: string) => {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/sign-up/email',
        headers: { origin: appUrl },
        payload: {
          name: 'Pessoa',
          email,
          password: 'senha-forte-1',
          inviteCode: await createAdminInvite(temp.url),
        },
      });
      const raw = res.headers['set-cookie'];
      const cookie = (Array.isArray(raw) ? raw : [String(raw)])
        .map((c) => c.split(';')[0])
        .join('; ');
      const spaceId = (
        await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })
      ).json().activeSpaceId as string;
      return { cookie, spaceId };
    };
    const a = await signup('ai-imp-a@ex.com');
    const b = await signup('ai-imp-b@ex.com');
    cookieA = a.cookie;
    spaceA = a.spaceId;
    cookieB = b.cookie;

    accountA = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceA}/accounts`,
        headers: { cookie: cookieA, origin: appUrl },
        payload: {
          name: 'Nubank',
          type: 'checking',
          initialBalance: 100000,
          initialDate: '2026-12-01',
        },
      })
    ).json().id;

    const cats = (
      await app.inject({
        method: 'GET',
        url: `/api/spaces/${spaceA}/categories`,
        headers: { cookie: cookieA },
      })
    ).json().items as { id: string; name: string }[];
    marketCatId = cats.find((c) => c.name === 'Mercado')?.id ?? '';
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('queues only uncategorized lines, masks PII, returns suggestions and enforces space isolation', async () => {
    suggestSpy.mockImplementationOnce(async (lines) => {
      // CPF deve chegar mascarado ao provedor.
      expect(lines[0]?.description).not.toContain('123.456.789-01');
      return lines.map((l) => ({
        importKey: l.id,
        categoryId: marketCatId,
        categoryName: 'Mercado',
        specialKind: 'expense',
        confidence: 0.9,
        reason: 'Estabelecimento desconhecido parecido com mercado.',
      }));
    });

    const csv = ['Data;Descrição;Valor', '15/12/2026;LOJA XYZ 123.456.789-01;-49,90'].join('\n');
    const previewRes = await app.inject({
      method: 'POST',
      url: `/api/spaces/${spaceA}/import/preview`,
      headers: { cookie: cookieA, origin: appUrl },
      payload: { accountId: accountA, format: 'csv', content: csv },
    });
    expect(previewRes.statusCode).toBe(200);
    const preview = previewRes.json();
    expect(preview.aiBatchId).toBeTruthy();

    // Aguarda execução assíncrona do job sem flakiness sob carga paralela.
    let batch: { status: string; suggestions: { categoryId: string | null }[] } = {
      status: 'pending',
      suggestions: [],
    };
    for (let attempt = 0; attempt < 40; attempt++) {
      const sugRes = await app.inject({
        method: 'GET',
        url: `/api/spaces/${spaceA}/import/suggestions/${preview.aiBatchId}`,
        headers: { cookie: cookieA },
      });
      expect(sugRes.statusCode).toBe(200);
      batch = sugRes.json();
      if (batch.status !== 'pending') break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // Isolamento: usuário B não vê batch do espaço A.
    const crossSpace = await app.inject({
      method: 'GET',
      url: `/api/spaces/${spaceA}/import/suggestions/${preview.aiBatchId}`,
      headers: { cookie: cookieB },
    });
    expect(crossSpace.statusCode).toBe(404);

    // Espaço A recebe sugestão pronta.
    expect(batch.status).toBe('done');
    expect(batch.suggestions).toHaveLength(1);
    expect(batch.suggestions[0]?.categoryId).toBe(marketCatId);
    expect(db).toBeDefined();
  });

  it('commits idempotently without duplicating on repeat import', async () => {
    const csv = ['Data;Descrição;Valor', '16/12/2026;MERCADO TESTE IDEMP;-25,00'].join('\n');
    const preview = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceA}/import/preview`,
        headers: { cookie: cookieA, origin: appUrl },
        payload: { accountId: accountA, format: 'csv', content: csv },
      })
    ).json();
    const row = preview.rows[0];
    const commit1 = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceA}/import/commit`,
        headers: { cookie: cookieA, origin: appUrl },
        payload: {
          accountId: accountA,
          items: [
            {
              date: row.date,
              type: row.type,
              amount: row.amount,
              description: row.description,
              importKey: row.importKey,
              categoryId: marketCatId,
            },
          ],
        },
      })
    ).json();
    expect(commit1.created).toBe(1);

    const commit2 = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${spaceA}/import/commit`,
        headers: { cookie: cookieA, origin: appUrl },
        payload: {
          accountId: accountA,
          items: [
            {
              date: row.date,
              type: row.type,
              amount: row.amount,
              description: row.description,
              importKey: row.importKey,
              categoryId: marketCatId,
            },
          ],
        },
      })
    ).json();
    expect(commit2.created).toBe(0);
    expect(commit2.skipped).toBe(1);
  });
});
