import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createNoneAiProvider, type AiProvider } from '../../ai';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('insights and simulations API (15.5)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;

  const api = (method: 'GET' | 'POST', path: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/spaces/${spaceId}${path}`,
      headers: { cookie, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  const aiSummarySpy = vi.fn<AiProvider['summarizeInsights']>();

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
      ...createNoneAiProvider(),
      provider: 'ollama',
      model: 'qwen3.5:4b',
      isEnabled: () => true,
      summarizeInsights: aiSummarySpy,
    };
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-20', ai: fakeAi });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'insights@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()
      .activeSpaceId;
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('detects variable recurring income/expenses, spikes and simulates scenarios', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 200000,
        initialDate: '2026-08-01',
      })
    ).json();
    const cats = (await api('GET', '/categories')).json().items as { id: string; name: string }[];
    const casaId = cats.find((c) => c.name === 'Contas da casa')?.id;
    const salId = cats.find((c) => c.name === 'Salário')?.id;

    for (const [date, amount] of [
      ['2026-10-05', 400000],
      ['2026-11-05', 420000],
      ['2026-12-05', 440000],
    ] as const) {
      await api('POST', '/transactions', {
        type: 'income',
        status: 'settled',
        amount,
        date,
        description: 'SALARIO EMPRESA',
        accountId: acc.id,
        categoryId: salId,
      });
    }
    for (const [date, amount] of [
      ['2026-10-10', 12000],
      ['2026-11-10', 13000],
      ['2026-12-10', 22000],
    ] as const) {
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'settled',
        amount,
        date,
        description: 'ENEL ENERGIA',
        accountId: acc.id,
        categoryId: casaId,
      });
    }

    const res = await api('GET', '/insights');
    expect(res.statusCode).toBe(200);
    const data = res.json();
    expect(data.narrative).toBeNull();
    expect(data.recurringPatterns.length).toBeGreaterThanOrEqual(2);
    const enel = data.recurringPatterns.find((p: { description: string }) =>
      p.description.includes('ENEL'),
    );
    expect(enel.isVariable).toBe(true);
    expect(enel.estimated).toBe(true);
    expect(data.behavior.categorySpikes.length).toBeGreaterThanOrEqual(1);
    expect(data.behavior.recurringIncreases.length).toBeGreaterThanOrEqual(1);

    const simRes = await api('POST', '/insights/simulate', {
      label: 'Novo gasto mensal',
      months: 3,
      monthlyExpenseDelta: 100000,
    });
    expect(simRes.statusCode).toBe(200);
    const sim = simRes.json();
    expect(sim.estimated).toBe(true);
    expect(sim.months).toHaveLength(3);
    expect(sim.deltaEndBalance).toBe(-300000);

    aiSummarySpy.mockResolvedValueOnce('Resumo com valores formatados.');
    const nar1 = await api('GET', '/insights?narrative=true');
    const nar2 = await api('GET', '/insights?narrative=true');
    expect(nar1.statusCode).toBe(200);
    expect(nar1.json().narrative).toBe('Resumo com valores formatados.');
    expect(nar2.json().narrative).toBe('Resumo com valores formatados.');
    expect(aiSummarySpy).toHaveBeenCalledTimes(1);
    const payload = aiSummarySpy.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(String(payload.receitaAtual)).toMatch(/^R\$ /);
    expect(String(payload.despesaAtual)).toMatch(/^R\$ /);
    const spikes = payload.picosCategoria as { valorAtual: string; mediaAnterior: string }[];
    expect(spikes[0]?.valorAtual).toMatch(/^R\$ /);
    expect(spikes[0]?.mediaAnterior).toMatch(/^R\$ /);
  });
});
