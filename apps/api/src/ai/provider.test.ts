import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app';
import { createAuth } from '../auth/auth';
import { createAdminInvite } from '../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../test/temp-db';
import {
  createAiProvider,
  createNoneAiProvider,
  createOllamaAiProvider,
  formatBrlForAi,
  maskSensitiveText,
} from './index';
import { parseRawImportSuggestions, parseRawPdfRows } from './schemas';

const appUrl = 'http://localhost:5174';

describe('AI provider layer (15.2)', () => {
  it('masks CPF, CNPJ, card, random Pix UUID, email, phone, long numeric IDs and titular names', () => {
    const raw =
      'PIX ENVIADO SAMUEL FREITAS 123.456.789-01 12.345.678/0001-99 1234-5678-9012-3456 550e8400-e29b-41d4-a716-446655440000 user@exemplo.com (11) 98765-4321 987654321';
    const masked = maskSensitiveText(raw, {
      selfNames: ['Samuel Freitas'],
      cpfFragments: ['123456'],
    });
    expect(masked).not.toContain('SAMUEL FREITAS');
    expect(masked).not.toContain('123.456.789-01');
    expect(masked).not.toContain('12.345.678/0001-99');
    expect(masked).not.toContain('1234-5678-9012-3456');
    expect(masked).not.toContain('550e8400-e29b-41d4-a716-446655440000');
    expect(masked).not.toContain('user@exemplo.com');
    expect(masked).not.toContain('98765-4321');
    expect(masked).not.toContain('987654321');
    expect(masked).toContain('[TITULAR]');
    expect(masked).toContain('[CNPJ]');
    expect(masked).toContain('[CARTAO]');
    expect(masked).toContain('[CHAVE_PIX]');
    expect(masked).toContain('[EMAIL]');
  });

  it('none provider stays disabled and returns safe empty values', async () => {
    const none = createNoneAiProvider();
    expect(none.isEnabled()).toBe(false);
    expect(none.provider).toBe('none');
    expect(none.model).toBeNull();
    expect(await none.health()).toBe(false);
    expect(await none.suggestImportLines([], [], [])).toEqual([]);
    expect(
      await none.parseQuickEntry('mercado 50', {
        today: '2026-12-29',
        accounts: [],
        cards: [],
        categories: [],
        contacts: [],
      }),
    ).toBeNull();
    expect(await none.chatWithTools([], [])).toEqual({ content: '', toolCalls: [] });
    expect(await none.extractPdfRows('texto')).toEqual([]);
    expect(await none.summarizeInsights({})).toBeNull();
  });

  it('factory defaults to none when AI_PROVIDER=ollama has empty model', () => {
    const ai = createAiProvider({
      provider: 'ollama',
      url: 'http://ollama:11434',
      model: '   ',
      timeoutMs: 10000,
    });
    expect(ai.provider).toBe('none');
    expect(ai.isEnabled()).toBe(false);
  });

  it('ollama provider sends think=false and num_ctx=4096 and validates structured JSON', async () => {
    let capturedBody: Record<string, unknown> = {};
    let sawBody = false;
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).endsWith('/api/tags')) {
        return new Response(JSON.stringify({ models: [{ name: 'qwen3.5:4b' }] }), { status: 200 });
      }
      capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      sawBody = true;
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              items: [
                {
                  id: 'k1',
                  category: 'Mercado',
                  specialKind: 'expense',
                  confidence: 0.92,
                  reason: 'Compra em supermercado.',
                },
                {
                  id: 'unknown-id',
                  category: 'Mercado',
                  confidence: 0.9,
                  reason: 'Deve ser ignorado.',
                },
              ],
            }),
          },
        }),
        { status: 200 },
      );
    });

    const ai = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: fetchMock as typeof fetch,
    });

    expect(ai.isEnabled()).toBe(true);
    expect(await ai.health()).toBe(true);

    const res = await ai.suggestImportLines(
      [{ id: 'k1', date: '2026-12-20', description: 'CARREFOUR', amount: 15000, type: 'expense' }],
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Mercado', kind: 'expense' }],
      [],
    );

    expect(sawBody).toBe(true);
    expect(capturedBody.think).toBe(false);
    expect((capturedBody.options as Record<string, unknown>).num_ctx).toBe(4096);
    expect(res).toEqual([
      {
        importKey: 'k1',
        categoryId: '11111111-1111-4111-8111-111111111111',
        categoryName: 'Mercado',
        suggestedNewCategory: null,
        suggestedParentCategory: null,
        specialKind: 'expense',
        confidence: 0.92,
        reason: 'Compra em supermercado.',
      },
    ]);
  });

  it('suggestImportLines preserves novel suggestedNewCategory and collapses existing ones', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                items: [
                  {
                    id: 'k1',
                    category: null,
                    suggestedNewCategory: 'Pet',
                    specialKind: 'expense',
                    confidence: 0.88,
                    reason: 'Compra em petshop.',
                  },
                  {
                    id: 'k2',
                    category: null,
                    suggestedNewCategory: 'mercado',
                    specialKind: 'expense',
                    confidence: 0.9,
                    reason: 'Supermercado.',
                  },
                ],
              }),
            },
          }),
          { status: 200 },
        ),
    );
    const ai = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: fetchMock as typeof fetch,
    });
    const res = await ai.suggestImportLines(
      [
        { id: 'k1', date: '2026-12-20', description: 'PETZ', amount: 8500, type: 'expense' },
        { id: 'k2', date: '2026-12-20', description: 'EXTRA', amount: 5000, type: 'expense' },
      ],
      [{ id: '11111111-1111-4111-8111-111111111111', name: 'Mercado', kind: 'expense' }],
      [],
    );
    expect(res).toEqual([
      {
        importKey: 'k1',
        categoryId: null,
        categoryName: null,
        suggestedNewCategory: 'Pet',
        suggestedParentCategory: null,
        specialKind: 'expense',
        confidence: 0.88,
        reason: 'Compra em petshop.',
      },
      {
        importKey: 'k2',
        categoryId: '11111111-1111-4111-8111-111111111111',
        categoryName: 'Mercado',
        suggestedNewCategory: null,
        suggestedParentCategory: null,
        specialKind: 'expense',
        confidence: 0.9,
        reason: 'Supermercado.',
      },
    ]);
  });

  it('suggestImportLines matches hierarchical subcategories and validates suggestedParentCategory', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            message: {
              content: JSON.stringify({
                items: [
                  {
                    id: 'k1',
                    category: 'Transporte > Combustível',
                    specialKind: 'expense',
                    confidence: 0.94,
                    reason: 'Abastecimento.',
                  },
                  {
                    id: 'k2',
                    category: null,
                    suggestedNewCategory: 'Seguro Moto',
                    suggestedParentCategory: 'Transporte',
                    specialKind: 'expense',
                    confidence: 0.85,
                    reason: 'Seguro veicular.',
                  },
                  {
                    id: 'k3',
                    category: null,
                    suggestedNewCategory: 'Ração',
                    suggestedParentCategory: 'Categoria Inexistente',
                    specialKind: 'expense',
                    confidence: 0.8,
                    reason: 'Petshop.',
                  },
                ],
              }),
            },
          }),
          { status: 200 },
        ),
    );
    const ai = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: fetchMock as typeof fetch,
    });
    const res = await ai.suggestImportLines(
      [
        {
          id: 'k1',
          date: '2026-11-10',
          description: 'POSTO SHELL',
          amount: 15000,
          type: 'expense',
        },
        {
          id: 'k2',
          date: '2026-11-16',
          description: 'SEGURO INOVAR',
          amount: 6800,
          type: 'expense',
        },
        { id: 'k3', date: '2026-11-20', description: 'PETZ', amount: 9000, type: 'expense' },
      ],
      [
        { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Transporte', kind: 'expense' },
        {
          id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          name: 'Combustível',
          kind: 'expense',
          parentName: 'Transporte',
        },
      ],
      [],
    );
    expect(res).toEqual([
      {
        importKey: 'k1',
        categoryId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        categoryName: 'Transporte › Combustível',
        suggestedNewCategory: null,
        suggestedParentCategory: null,
        specialKind: 'expense',
        confidence: 0.94,
        reason: 'Abastecimento.',
      },
      {
        importKey: 'k2',
        categoryId: null,
        categoryName: null,
        suggestedNewCategory: 'Seguro Moto',
        suggestedParentCategory: 'Transporte',
        specialKind: 'expense',
        confidence: 0.85,
        reason: 'Seguro veicular.',
      },
      {
        importKey: 'k3',
        categoryId: null,
        categoryName: null,
        suggestedNewCategory: 'Ração',
        suggestedParentCategory: null,
        specialKind: 'expense',
        confidence: 0.8,
        reason: 'Petshop.',
      },
    ]);
  });

  it('ollama provider gracefully falls back on malformed JSON, timeout and network error', async () => {
    const badJsonFetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ message: { content: 'não é json válido {{' } }), {
          status: 200,
        }),
    );
    const aiBad = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: badJsonFetch as typeof fetch,
    });
    expect(
      await aiBad.suggestImportLines(
        [{ id: 'k1', date: '2026-12-20', description: 'LOJA', amount: 5000, type: 'expense' }],
        [],
        [],
      ),
    ).toEqual([]);

    const offlineFetch = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const aiOffline = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: offlineFetch as typeof fetch,
    });
    expect(await aiOffline.health()).toBe(false);
    expect(await aiOffline.extractPdfRows('texto')).toEqual([]);

    const abortFetch = vi.fn(async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    });
    const aiTimeout = createOllamaAiProvider({
      url: 'http://ollama:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: abortFetch as typeof fetch,
    });
    expect(await aiTimeout.summarizeInsights({ total: 100 })).toBeNull();
  });

  it('parseRawPdfRows keeps valid entries even when SALDO DIA 0,00 rows are present', () => {
    const rows = parseRawPdfRows({
      rows: [
        { date: '2026-11-10', description: 'SALDO DIA', signedAmountCents: 0 },
        { date: '2026-11-10', description: 'DEBITO PRESTACAO HAB', signedAmountCents: -52555 },
        { date: 'invalid-date', description: 'Lixo', signedAmountCents: -100 },
        { date: '2026-11-09', description: 'SALDO DO DIA', signedAmountCents: 53237 },
        { date: '2026-11-07', description: 'CRED PIX CHAVE', signedAmountCents: 52600 },
      ],
    });
    expect(rows).toEqual([
      { date: '2026-11-10', description: 'DEBITO PRESTACAO HAB', signedAmountCents: -52555 },
      { date: '2026-11-07', description: 'CRED PIX CHAVE', signedAmountCents: 52600 },
    ]);
  });

  it('formats BRL cents with integer arithmetic for AI prompts (20.1)', () => {
    expect(formatBrlForAi(0)).toBe('R$ 0,00');
    expect(formatBrlForAi(5)).toBe('R$ 0,05');
    expect(formatBrlForAi(123456)).toBe('R$ 1.234,56');
    expect(formatBrlForAi(-9990)).toBe('-R$ 99,90');
  });

  it('parseRawImportSuggestions validates per-item and trims long fields (20.2)', () => {
    const items = parseRawImportSuggestions({
      items: [
        { id: '', category: 'Mercado', confidence: 0.9, reason: 'sem id deve sair' },
        {
          id: 'k1',
          category: 'Mercado',
          confidence: 1.5,
          reason: 'a'.repeat(320),
        },
        {
          id: 'k2',
          category: 'Transporte',
          confidence: 0.8,
          reason: 'válida',
        },
      ],
    });
    expect(items).toHaveLength(2);
    expect(items[0]?.id).toBe('k1');
    expect(items[0]?.confidence).toBe(1);
    expect(items[0]?.reason.length).toBe(240);
    expect(items[1]?.id).toBe('k2');
  });

  it('parseRawPdfRows filters accented SALDO DISPONÍVEL lines (20.2)', () => {
    const rows = parseRawPdfRows({
      rows: [
        { date: '2026-11-10', description: 'SALDO DISPONÍVEL', signedAmountCents: 10000 },
        { date: '2026-11-10', description: 'PADARIA BOM PAO', signedAmountCents: -1250 },
      ],
    });
    expect(rows).toEqual([
      { date: '2026-11-10', description: 'PADARIA BOM PAO', signedAmountCents: -1250 },
    ]);
  });

  it('suggestImportLines enforces matched category kind matches line type (20.2)', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify({
              items: [
                {
                  id: 'exp-1',
                  category: 'Salário',
                  confidence: 0.9,
                  reason: 'Categoria errada de receita em despesa.',
                },
                {
                  id: 'inc-1',
                  category: 'Salário',
                  confidence: 0.95,
                  reason: 'Receita compatível.',
                },
              ],
            }),
          },
        }),
        { status: 200 },
      );
    });
    const ai = createOllamaAiProvider({
      url: 'http://ollama.local:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: fetchMock,
    });
    const suggestions = await ai.suggestImportLines(
      [
        {
          id: 'exp-1',
          description: 'LOJA XYZ',
          amount: 10000,
          type: 'expense',
          date: '2026-12-10',
        },
        {
          id: 'inc-1',
          description: 'EMPRESA PAGTO',
          amount: 300000,
          type: 'income',
          date: '2026-12-05',
        },
      ],
      [
        { id: 'cat-sal', name: 'Salário', kind: 'income' },
        { id: 'cat-out', name: 'Outros', kind: 'expense' },
      ],
      [],
    );
    expect(suggestions).toHaveLength(2);
    expect(suggestions.find((s) => s.importKey === 'exp-1')?.categoryId).toBeNull();
    expect(suggestions.find((s) => s.importKey === 'inc-1')?.categoryId).toBe('cat-sal');
  });

  it('injects userMemories in dedicated section even with more than 30 examples (20.3)', async () => {
    let systemPrompt = '';
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: { role: string; content: string }[];
      };
      systemPrompt = body.messages[0]?.content ?? '';
      return new Response(JSON.stringify({ message: { content: JSON.stringify({ items: [] }) } }), {
        status: 200,
      });
    });
    const ai = createOllamaAiProvider({
      url: 'http://ollama.local:11434',
      model: 'qwen3.5:4b',
      timeoutMs: 5000,
      fetchImpl: fetchMock,
    });
    const manyExamples = Array.from({ length: 35 }, (_, idx) => ({
      description: `LOJA ${idx}`,
      type: 'expense' as const,
      categoryName: 'Outros',
    }));
    await ai.suggestImportLines(
      [{ id: 'l1', description: 'MERCADO Z', amount: 1000, type: 'expense', date: '2026-12-10' }],
      [{ id: 'c1', name: 'Mercado', kind: 'expense' }],
      manyExamples,
      { userMemories: ['Pix para oficina costuma ser manutenção da moto.'] },
    );
    expect(systemPrompt).toContain('<preferencias_do_usuario>');
    expect(systemPrompt).toContain('manutenção da moto');
    expect(systemPrompt).toContain('</preferencias_do_usuario>');
    expect(systemPrompt).not.toContain('LOJA 34');
  });

  it.skipIf(!testDatabaseUrl)(
    'GET /api/ai/status requires auth and reports disabled status cleanly',
    async () => {
      const temp = await createTempDb();
      const auth = createAuth({
        db: temp.db,
        secret: 'test-secret-test-secret-test-secret-00',
        appUrl,
        production: false,
      });
      const app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-29' });
      try {
        const unauth = await app.inject({ method: 'GET', url: '/api/ai/status' });
        expect(unauth.statusCode).toBe(401);

        const signup = await app.inject({
          method: 'POST',
          url: '/api/auth/sign-up/email',
          headers: { origin: appUrl },
          payload: {
            name: 'Samuel',
            email: 'ai-status@example.com',
            password: 'senha-forte-1',
            inviteCode: await createAdminInvite(temp.url),
          },
        });
        const raw = signup.headers['set-cookie'];
        const cookie = (Array.isArray(raw) ? raw : [String(raw)])
          .map((c) => c.split(';')[0])
          .join('; ');
        const res = await app.inject({
          method: 'GET',
          url: '/api/ai/status',
          headers: { cookie, origin: appUrl },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({
          enabled: false,
          available: false,
        });
      } finally {
        await app.close();
        await temp.drop();
      }
    },
  );
});
