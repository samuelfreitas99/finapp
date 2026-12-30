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

  it('home forecast balance equals the first projected month closing balance (ADR-021)', async () => {
    // Cartão com fechamento 12 e vencimento 20: compra em 10/10 cai na fatura de outubro
    // (vence em 5 dias a partir de TODAY=15/10), entrando no mês corrente e em Próximos vencimentos.
    const octCard = (
      await api('POST', '/cards', {
        name: 'Inter',
        limitAmount: 500000,
        closingDay: 12,
        dueDay: 20,
        paymentAccountId: accountId,
      })
    ).json();
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 45000,
      date: '2026-10-10',
      description: 'Supermercado',
      cardId: octCard.id,
    });
    // Despesa fixa em conta (dia 25) e carnê (vence 22/10).
    await api('POST', '/recurrences', {
      type: 'expense',
      description: 'Internet',
      amount: 12000,
      frequency: 'monthly',
      dayRule: { kind: 'fixed_day', day: 25 },
      startDate: '2026-10-01',
      accountId,
    });
    await api('POST', '/installment-plans', {
      description: 'Curso',
      accountId,
      totalAmount: 60000,
      installments: 2,
      firstDate: '2026-10-01',
      firstDueDate: '2026-10-22',
    });

    const home = (await api('GET', '/dashboard')).json();
    const proj = (await api('GET', '/projection?months=2')).json();

    expect(home.balance).toBe(proj.startingBalance);
    expect(home.forecastBalance).toBe(proj.months[0].closingBalance);
    expect(home.toPay).toBe(proj.months[0].committed + proj.months[0].otherExpenses);
    // Fixa (12000) + carnê (30000) + fatura Inter (45000).
    expect(home.toPay).toBe(12000 + 30000 + 45000);
    expect(home.upcomingInvoices).toEqual([
      expect.objectContaining({
        cardId: octCard.id,
        cardName: 'Inter',
        referenceMonth: '2026-10',
        dueDate: '2026-10-20',
        amount: 45000,
      }),
    ]);

    const novHome = (await api('GET', '/dashboard?month=2026-11')).json();
    expect(novHome.forecastBalance).toBe(proj.months[1].closingBalance);
    expect(novHome.toPay).toBe(proj.months[1].committed + proj.months[1].otherExpenses);

    // 14.1: Saídas do mês e top categorias no Início batem exatamente com Relatórios (competência).
    const octReport = (await api('GET', '/reports/by-category?from=2026-10&to=2026-10')).json();
    expect(home.expense.settled).toBe(octReport.total);
    expect(home.topCategories.reduce((s: number, c: { amount: number }) => s + c.amount, 0)).toBe(
      octReport.total,
    );
    expect(home.lowestBalance60d.balance).toBeLessThanOrEqual(home.forecastBalance);
  });

  it('includes debt installments in commitments and dashboard planned totals, and shifts financing on propertyWorstCase', async () => {
    const prop = (
      await api('POST', '/debts', {
        name: 'Apto Teste',
        kind: 'property',
        completionDate: '2026-11-30',
        completionDeadline: '2027-01-31',
        paymentAccountId: accountId,
        phases: [
          {
            name: 'Juros',
            system: 'variable',
            firstDueDate: '2026-10-20',
            endsAtCompletion: true,
            values: [{ month: '2026-10', amount: 50000 }],
          },
          {
            name: 'Financiamento',
            system: 'fixed',
            installments: 2,
            installmentAmount: 200000,
            firstDueDate: '2026-12-10',
            startsAfterCompletion: true,
          },
        ],
      })
    ).json();

    const commitments = (await api('GET', '/commitments?from=2026-10&to=2026-12')).json();
    const allItems = commitments.months.flatMap(
      (m: { items: { kind: string; debtId: string | null }[] }) => m.items,
    );
    expect(
      allItems.some(
        (i: { kind: string; debtId: string | null }) => i.kind === 'debt' && i.debtId === prop.id,
      ),
    ).toBe(true);

    const home = (await api('GET', '/dashboard?month=2026-10')).json();
    // Fixa (12000) + carnê (30000) + parcela de juros de obra (50000).
    expect(home.expense.planned).toBe(12000 + 30000 + 50000);

    // Pior caso: adia entrega de nov/26 para jan/27 -> financiamento sai de dez/26 e vai para fev/27.
    const decBase = (await api('GET', '/projection/month/2026-12')).json();
    const decWorst = (await api('GET', '/projection/month/2026-12?propertyWorstCase=true')).json();
    const baseFin = decBase.items.filter(
      (i: { debtId: string | null; description: string }) =>
        i.debtId === prop.id && i.description.includes('Financiamento'),
    );
    const worstFin = decWorst.items.filter(
      (i: { debtId: string | null; description: string }) =>
        i.debtId === prop.id && i.description.includes('Financiamento'),
    );
    expect(baseFin.length).toBe(1);
    expect(worstFin.length).toBe(0);
  });
});
