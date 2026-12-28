import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import { settleDueCardItems } from '../jobs/card-items';
import { createAuth } from '../auth/auth';
import { createAdminInvite } from '../cli/create-invite';
import { createTempDb, testDatabaseUrl } from './temp-db';

const appUrl = 'http://localhost:5174';
const TODAY = '2026-10-15';

describe.skipIf(!testDatabaseUrl)('consistency across screens (integration)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let cardId: string;
  let accountId: string;
  let testDb: Awaited<ReturnType<typeof createTempDb>>['db'];

  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  const api = (method: Method, path: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/spaces/${spaceId}${path}`,
      headers: { cookie, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  beforeAll(async () => {
    const temp = await createTempDb();
    drop = temp.drop;
    testDb = temp.db;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    app = buildApp({ db: temp.db, auth, appUrl, today: () => TODAY });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'samuel@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json()
      .activeSpaceId;
    accountId = (
      await api('POST', '/accounts', {
        name: 'Conta',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-01-01',
      })
    ).json().id;
    cardId = (
      await api('POST', '/cards', {
        name: 'Nubank',
        limitAmount: 1000000,
        closingDay: 3,
        dueDay: 10,
        paymentAccountId: accountId,
      })
    ).json().id;
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  const total = (items: { amount: number }[]) => items.reduce((s, i) => s + i.amount, 0);

  it('reports, monthly report and budgets agree on card items by invoice month', async () => {
    const food = (await api('GET', '/categories?kind=expense'))
      .json()
      .items.find((c: { parentId: string | null }) => !c.parentId).id as string;
    await api('PUT', '/budgets', { categoryId: food, amount: 100000 });

    // Compra à vista no cartão (fatura de novembro) e parcelado 3x (nov, dez, jan).
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 20000,
      date: '2026-10-10',
      description: 'Mercado',
      cardId,
      categoryId: food,
    });
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Colher',
        cardId,
        categoryId: food,
        totalAmount: 9000,
        installments: 3,
        firstDate: '2026-10-05',
      })
    ).json();
    expect(plan.entries).toHaveLength(3);
    // Despesa de conta efetivada em outubro.
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 7000,
      date: '2026-10-10',
      description: 'Farmácia',
      accountId,
      categoryId: food,
    });

    // A parcela de dezembro (data 05/11) só entra nos números depois de efetivada.
    await settleDueCardItems(testDb, '2026-11-20');

    const expected: Record<string, number> = {
      '2026-10': 7000,
      '2026-11': 20000 + 3000, // compra + parcela 1
      '2026-12': 3000,
    };
    for (const [month, amount] of Object.entries(expected)) {
      const byCategory = (
        await api('GET', `/reports/by-category?from=${month}&to=${month}`)
      ).json();
      const budget = (await api('GET', `/budgets?month=${month}`)).json();
      const monthly = (await api('GET', '/reports/monthly?months=4')).json();
      const row = monthly.items.find((i: { month: string }) => i.month === month);
      expect(byCategory.total, `relatório ${month}`).toBe(amount);
      expect(
        total(budget.items.map((i: { spent: number }) => ({ amount: i.spent }))),
        `orçamento ${month}`,
      ).toBe(amount);
      // O relatório mensal vai só até o mês corrente.
      if (row) expect(row.expense, `mensal ${month}`).toBe(amount);
    }
  });

  it('never lists card items as overdue on the home screen', async () => {
    const home = (await api('GET', '/dashboard?month=2026-10')).json();
    expect(home.overdueCount).toBe(0);
    expect(home.upcoming.every((t: { cardId: string | null }) => !t.cardId)).toBe(true);
  });

  // Início e Planejamento ainda usam coletas diferentes de previstos (tarefa 11.2).
  it.todo('home forecast balance equals the first projected month closing balance');
});
