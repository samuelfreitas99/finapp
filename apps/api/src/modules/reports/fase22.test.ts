import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';
// Dia 03/01: deve sugerir o mês anterior (2026-12) por padrão no fechamento.
const TODAY = '2027-01-03';

describe.skipIf(!testDatabaseUrl)('fase 22.2 features API (integration)', () => {
  let drop: () => Promise<void>;
  let url: string;
  let app: ReturnType<typeof buildApp>;
  let cookieA: string;
  let spaceA: string;
  let cookieB: string;
  let spaceB: string;

  const signUp = async (name: string, email: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: { name, email, password: 'senha-forte-1', inviteCode: await createAdminInvite(url) },
    });
    const raw = res.headers['set-cookie'];
    const c = (Array.isArray(raw) ? raw : [String(raw)]).map((x) => x.split(';')[0]).join('; ');
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: c } });
    return { cookie: c, spaceId: me.json().activeSpaceId as string };
  };

  const call = (
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    space: string,
    path: string,
    payload?: unknown,
    as = cookieA,
  ) =>
    app.inject({
      method,
      url: `/api/spaces/${space}${path}`,
      headers: { cookie: as, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    url = temp.url;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    app = buildApp({ db: temp.db, auth, appUrl, today: () => TODAY });
    ({ cookie: cookieA, spaceId: spaceA } = await signUp('Samuel', 'f22-a@ex.com'));
    ({ cookie: cookieB, spaceId: spaceB } = await signUp('Outro', 'f22-b@ex.com'));
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('splits dashboard balance into available and reserved including checking reserve accounts', async () => {
    const checkingMain = (
      await call('POST', spaceA, '/accounts', {
        name: 'Corrente Dia a Dia',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-12-01',
      })
    ).json();
    const checkingReserve = (
      await call('POST', spaceA, '/accounts', {
        name: 'Corrente Reserva Emergência',
        type: 'checking',
        initialBalance: 250000,
        initialDate: '2026-12-01',
        isReserve: true,
      })
    ).json();
    const pocket = (
      await call('POST', spaceA, '/accounts', {
        name: 'Caixinha',
        type: 'savings',
        parentAccountId: checkingMain.id,
        initialBalance: 50000,
        initialDate: '2026-12-01',
      })
    ).json();
    const excluded = (
      await call('POST', spaceA, '/accounts', {
        name: 'Investimento Externo',
        type: 'investment',
        initialBalance: 900000,
        initialDate: '2026-12-01',
        includeInTotals: false,
      })
    ).json();

    expect(checkingMain.isReserve).toBe(false);
    expect(checkingReserve.isReserve).toBe(true);
    expect(pocket.isReserve).toBe(true);
    expect(excluded.isReserve).toBe(false);
    expect(excluded.passThrough).toBe(false);

    const dash = (await call('GET', spaceA, '/dashboard')).json();
    expect(dash.balance).toBe(400000);
    expect(dash.availableBalance).toBe(100000);
    expect(dash.reservedBalance).toBe(300000);
  });

  it('groups third-party movements, isolates spaces, supports cleanup and month-close', async () => {
    const accounts = (await call('GET', spaceA, '/accounts')).json().items as { id: string }[];
    const accA = accounts[0]?.id as string;
    const accB = (
      await call(
        'POST',
        spaceB,
        '/accounts',
        { name: 'Conta B', type: 'checking', initialBalance: 0, initialDate: '2026-12-01' },
        cookieB,
      )
    ).json().id as string;

    const catsA = (await call('GET', spaceA, '/categories')).json().items as {
      id: string;
      name: string;
    }[];
    const foodA = catsA.find((c) => c.name === 'Alimentação')?.id as string;

    // Regra para sugestão na faxina.
    await call('POST', spaceA, '/category-rules', {
      pattern: 'PADARIA CENTRAL',
      categoryId: foodA,
    });

    // Terceiros no espaço A (Maria deve R$ 80) e espaço B (isolado).
    expect(
      (
        await call('POST', spaceA, '/transactions', {
          type: 'expense',
          amount: 20000,
          date: '2026-12-10',
          description: 'Compra Maria',
          accountId: accA,
          specialKind: 'third_party',
          paymentMethod: 'pix',
          pixCounterparty: 'Maria',
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call('POST', spaceA, '/transactions', {
          type: 'income',
          amount: 12000,
          date: '2026-12-12',
          description: 'Devolução Maria',
          accountId: accA,
          specialKind: 'third_party',
          paymentMethod: 'pix',
          pixCounterparty: 'Maria',
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await call(
          'POST',
          spaceB,
          '/transactions',
          {
            type: 'expense',
            amount: 99900,
            date: '2026-12-12',
            description: 'Terceiro Espaço B',
            accountId: accB,
            specialKind: 'third_party',
            paymentMethod: 'pix',
            pixCounterparty: 'Fulano B',
          },
          cookieB,
        )
      ).statusCode,
    ).toBe(201);

    const tp = (await call('GET', spaceA, '/reports/third-party')).json();
    expect(tp.pendingReceivable).toBe(8000);
    expect(tp.pendingPayable).toBe(0);
    expect(tp.openGroupsCount).toBe(1);
    expect(tp.groups.map((g: { label: string }) => g.label)).toEqual(['Maria']);

    // Despesa sem categoria + despesa alvo + reembolso sem vínculo.
    const uncat = (
      await call('POST', spaceA, '/transactions', {
        type: 'expense',
        amount: 1500,
        date: '2026-12-15',
        description: 'PADARIA CENTRAL COMPRA',
        accountId: accA,
      })
    ).json();
    const targetExp = (
      await call('POST', spaceA, '/transactions', {
        type: 'expense',
        amount: 7500,
        date: '2026-12-18',
        description: 'Farmácia compartilhada',
        accountId: accA,
        categoryId: foodA,
      })
    ).json();
    const reimb = (
      await call('POST', spaceA, '/transactions', {
        type: 'income',
        amount: 7500,
        date: '2026-12-20',
        description: 'Reembolso farmácia',
        accountId: accA,
        specialKind: 'reimbursement',
      })
    ).json();

    const cleanup = (await call('GET', spaceA, '/transactions/cleanup')).json();
    expect(cleanup.uncategorized).toHaveLength(1);
    expect(cleanup.uncategorized[0].id).toBe(uncat.id);
    expect(cleanup.uncategorized[0].suggestedCategoryId).toBe(foodA);
    expect(cleanup.uncategorized[0].suggestionSource).toBe('rule');

    expect(cleanup.unlinkedReimbursements).toHaveLength(1);
    expect(cleanup.unlinkedReimbursements[0].id).toBe(reimb.id);
    expect(cleanup.unlinkedReimbursements[0].candidates[0].id).toBe(targetExp.id);
    expect(cleanup.unlinkedReimbursements[0].candidates[0].exactAmount).toBe(true);

    // Fechamento do mês: no dia 03/01 sugere 2026-12 por padrão.
    const mc = (await call('GET', spaceA, '/month-close')).json();
    expect(mc.month).toBe('2026-12');
    expect(mc.totalCount).toBe(4);
    expect(mc.readyToClose).toBe(false);
    const cleanupStep = mc.steps.find((s: { id: string }) => s.id === 'cleanup');
    expect(cleanupStep.status).toBe('attention');

    // Aplica categoria e vincula reembolso em 1 clique.
    expect(
      (await call('PATCH', spaceA, `/transactions/${uncat.id}`, { categoryId: foodA })).statusCode,
    ).toBe(200);
    expect(
      (
        await call('PATCH', spaceA, `/transactions/${reimb.id}`, {
          reimbursesTransactionId: targetExp.id,
        })
      ).statusCode,
    ).toBe(200);

    const cleanupAfter = (await call('GET', spaceA, '/transactions/cleanup')).json();
    expect(cleanupAfter.uncategorized).toHaveLength(0);
    expect(cleanupAfter.unlinkedReimbursements).toHaveLength(0);
  });
});
