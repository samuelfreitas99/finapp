import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AiProvider } from '../../ai';
import { createNoneAiProvider } from '../../ai/none';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import type { Db } from '../../db/client';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

function makeMockAi(reply: string): { ai: AiProvider; calls: () => number } {
  let count = 0;
  const ai: AiProvider = {
    ...createNoneAiProvider(),
    isEnabled: () => true,
    health: async () => true,
    summarizeInsights: async () => {
      count += 1;
      return reply;
    },
  };
  return { ai, calls: () => count };
}

describe.skipIf(!testDatabaseUrl)('fase 23.3 ai-review endpoints (integration)', () => {
  let drop: () => Promise<void>;
  let db: Db;
  let appDet: ReturnType<typeof buildApp>;
  let appAi: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let mockCalls: () => number;

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    db = temp.db;
    const auth = createAuth({
      db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    const mock = makeMockAi('Resumo direto ao ponto usando Ollama e Qwen.');
    mockCalls = mock.calls;
    appDet = buildApp({ db, auth, appUrl, today: () => '2026-12-15' });
    appAi = buildApp({ db, auth, appUrl, today: () => '2026-12-15', ai: mock.ai });

    const res = await appDet.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Reviewer',
        email: 'rev@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await appDet.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()
      .activeSpaceId;

    const acc = (
      await appDet.inject({
        method: 'POST',
        url: `/api/spaces/${spaceId}/accounts`,
        headers: { cookie, origin: appUrl },
        payload: {
          name: 'Nubank',
          type: 'checking',
          initialBalance: 500_000,
          initialDate: '2026-10-01',
        },
      })
    ).json();

    const cats = (
      await appDet.inject({
        method: 'GET',
        url: `/api/spaces/${spaceId}/categories`,
        headers: { cookie },
      })
    ).json().items;
    const expCat = cats.find(
      (c: { kind: string; isSystem: boolean; parentId: string | null }) =>
        c.kind === 'expense' && !c.isSystem && !c.parentId,
    );
    const incCat = cats.find(
      (c: { kind: string; isSystem: boolean; parentId: string | null }) =>
        c.kind === 'income' && !c.isSystem && !c.parentId,
    );

    await appDet.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/transactions`,
      headers: { cookie, origin: appUrl },
      payload: {
        type: 'income',
        status: 'settled',
        amount: 600_000,
        date: '2026-12-05',
        description: 'Salário',
        accountId: acc.id,
        categoryId: incCat.id,
      },
    });
    await appDet.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/transactions`,
      headers: { cookie, origin: appUrl },
      payload: {
        type: 'expense',
        status: 'settled',
        amount: 90_000,
        date: '2026-12-10',
        description: 'Mercado',
        accountId: acc.id,
        categoryId: expCat.id,
      },
    });
    await appDet.inject({
      method: 'PUT',
      url: `/api/spaces/${spaceId}/budgets`,
      headers: { cookie, origin: appUrl },
      payload: { categoryId: expCat.id, month: null, amount: 100_000, rollover: false },
    });
    const planRes = await appDet.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/installment-plans`,
      headers: { cookie, origin: appUrl },
      payload: {
        description: 'Celular',
        accountId: acc.id,
        categoryId: expCat.id,
        installmentAmount: 25_000,
        installments: 2,
        startInstallment: 1,
        firstDate: '2026-12-10',
        firstDueDate: '2026-12-20',
      },
    });
    expect(planRes.statusCode).toBe(201);
    await appDet.inject({
      method: 'POST',
      url: `/api/spaces/${spaceId}/goals`,
      headers: { cookie, origin: appUrl },
      payload: { name: 'Viagem', targetAmount: 300_000, targetDate: '2027-12-01' },
    });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await appDet?.close();
    await appAi?.close();
    await drop?.();
  });

  const get = (app: ReturnType<typeof buildApp>, path: string) =>
    app.inject({ method: 'GET', url: `/api/spaces/${spaceId}${path}`, headers: { cookie } });

  it('returns deterministic summaries when AI is disabled', async () => {
    const inst = (await get(appDet, '/installment-plans/ai-review')).json();
    expect(inst.source).toBe('deterministic');
    expect(inst.endingSoon).toHaveLength(1);
    expect(inst.freedMonthlyAfterEndingSoon).toBe(25_000);

    const projRes = await get(
      appDet,
      '/projection/ai-review?includeCardAverage=true&propertyWorstCase=false',
    );
    expect(projRes.statusCode).toBe(200);
    const proj = projRes.json();
    expect(proj.source).toBe('deterministic');
    expect(proj.lowestMonth).toBeDefined();
    expect(typeof proj.summary).toBe('string');

    const bud = (await get(appDet, '/budgets/ai-review?month=2026-12')).json();
    expect(bud.source).toBe('deterministic');
    expect(bud.atRisk.length).toBe(1);

    const goal = (await get(appDet, '/goals/ai-review')).json();
    expect(goal.source).toBe('deterministic');
    expect(goal.activeCount).toBe(1);
    expect(goal.feasible).toBe(true);
  });

  it('returns sanitized AI summary and caches repeat calls when AI is enabled', async () => {
    const before = mockCalls();
    const r1 = (await get(appAi, '/installment-plans/ai-review')).json();
    expect(r1.source).toBe('ai');
    expect(r1.summary.toLowerCase()).not.toContain('ollama');
    expect(r1.summary.toLowerCase()).not.toContain('qwen');
    expect(mockCalls()).toBe(before + 1);

    const r2 = (await get(appAi, '/installment-plans/ai-review')).json();
    expect(r2.source).toBe('ai');
    expect(mockCalls()).toBe(before + 1); // cache hit

    const proj = (await get(appAi, '/projection/ai-review')).json();
    const bud = (await get(appAi, '/budgets/ai-review?month=2026-12')).json();
    const goal = (await get(appAi, '/goals/ai-review')).json();
    expect([proj.source, bud.source, goal.source]).toEqual(['ai', 'ai', 'ai']);
  });
});
