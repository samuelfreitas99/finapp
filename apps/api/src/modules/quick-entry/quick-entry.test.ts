import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiProvider } from '../../ai';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('quick-entry parse API (15.6)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  const aiParseSpy = vi.fn<AiProvider['parseQuickEntry']>();

  const api = (method: 'GET' | 'POST', path: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/spaces/${spaceId}${path}`,
      headers: { cookie, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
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
      suggestImportLines: async () => [],
      parseQuickEntry: aiParseSpy,
      chatWithTools: async () => ({ content: '', toolCalls: [] }),
      extractPdfRows: async () => [],
      summarizeInsights: async () => null,
    };
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-29', ai: fakeAi });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'quick-entry@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()
      .activeSpaceId;

    await api('POST', '/accounts', {
      name: 'Nubank',
      type: 'checking',
      initialBalance: 100000,
      initialDate: '2026-12-01',
    });
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('uses deterministic parser first without calling AI when complete', async () => {
    aiParseSpy.mockClear();
    const res = await api('POST', '/quick-entry/parse', {
      text: 'Gastei 52,90 no mercado hoje pelo Nubank',
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.source).toBe('deterministic');
    expect(data.parsed.amount).toBe(5290);
    expect(aiParseSpy).not.toHaveBeenCalled();
  });

  it('falls back to AI when amount or category is missing and never writes to DB', async () => {
    aiParseSpy.mockResolvedValueOnce({
      kind: 'expense',
      amountCents: 15000,
      description: 'Compra misteriosa',
      date: '2026-12-29',
      accountHint: 'Nubank',
      categoryHint: 'Compras',
      confidence: 0.85,
    });
    const res = await api('POST', '/quick-entry/parse', {
      text: 'comprei algo no xyz pelo Nubank',
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.source).toBe('ai');
    expect(data.parsed.amount).toBe(15000);
    expect(aiParseSpy).toHaveBeenCalledTimes(1);

    const txs = (await api('GET', '/transactions')).json().items;
    expect(txs).toHaveLength(0);
  });
});
