import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createNoneAiProvider, type AiProvider } from '../../ai';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('quick-entry parse API (15.6 & 18.3)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let appDisabled: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  const aiParseSpy = vi.fn<AiProvider['parseQuickEntry']>();
  const aiImageSpy = vi.fn<AiProvider['parseReceiptImage']>();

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
      parseReceiptImage: aiImageSpy,
      chatWithTools: async () => ({ content: '', toolCalls: [] }),
      extractPdfRows: async () => [],
      summarizeInsights: async () => null,
    };
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-29', ai: fakeAi });
    appDisabled = buildApp({
      db: temp.db,
      auth,
      appUrl,
      today: () => '2026-12-29',
      ai: createNoneAiProvider(),
    });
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
    await appDisabled?.close();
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

  it('ignores incompatible AI categoryHint kind (20.2)', async () => {
    aiParseSpy.mockResolvedValueOnce({
      kind: 'expense',
      amountCents: 8900,
      description: 'Compra aleatória',
      date: '2026-12-29',
      accountHint: 'Nubank',
      categoryHint: 'Salário',
      confidence: 0.85,
    });
    const res = await api('POST', '/quick-entry/parse', {
      text: 'comprei coisa misteriosa sem valor',
    });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.parsed.kind).toBe('expense');
    expect(data.parsed.categoryId).toBeNull();
  });

  it('parses a receipt image via AI preview without writing to DB', async () => {
    const fakeBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(120);
    aiImageSpy.mockResolvedValueOnce({
      kind: 'expense',
      amountCents: 4750,
      description: 'Padaria Central',
      date: '2026-12-29',
      accountHint: 'Nubank',
      categoryHint: 'Alimentação',
      confidence: 0.92,
    });
    const res = await api('POST', '/quick-entry/parse-image', { imageBase64: fakeBase64 });
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.source).toBe('ai');
    expect(data.parsed.amount).toBe(4750);
    expect(data.parsed.description).toBe('Padaria Central');
    expect(data.parsed.accountId).toBeTruthy();
    expect(data.parsed.categoryId).toBeTruthy();
    expect(aiImageSpy).toHaveBeenCalledTimes(1);

    const txs = (await api('GET', '/transactions')).json().items;
    expect(txs).toHaveLength(0);
  });

  it('returns 400 receipt_unreadable when AI cannot read the image', async () => {
    aiImageSpy.mockResolvedValueOnce(null);
    const res = await api('POST', '/quick-entry/parse-image', { imageBase64: 'B'.repeat(120) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('receipt_unreadable');
  });

  it('returns 400 ai_disabled when AI provider is disabled', async () => {
    const res = await appDisabled.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/quick-entry/parse-image`,
      headers: { cookie, origin: appUrl },
      payload: { imageBase64: 'C'.repeat(120) },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('ai_disabled');
  });
});
