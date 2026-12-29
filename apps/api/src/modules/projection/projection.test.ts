import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';
const TODAY = '2026-10-15';

describe.skipIf(!testDatabaseUrl)('projection API (integration)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;

  type Method = 'GET' | 'POST';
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
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  it('projects balance month by month from planned entries and invoices (RN 7)', async () => {
    const account = (
      await api('POST', '/accounts', {
        name: 'Conta',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-01-01',
      })
    ).json();
    // Reserva fora dos totais: não entra no saldo inicial.
    await api('POST', '/accounts', {
      name: 'Reserva',
      type: 'savings',
      initialBalance: 999999,
      initialDate: '2026-01-01',
      includeInTotals: false,
    });
    const card = (
      await api('POST', '/cards', {
        name: 'Nubank',
        limitAmount: 100000,
        closingDay: 3,
        dueDay: 10,
      })
    ).json();

    await api('POST', '/transactions', {
      type: 'income',
      status: 'planned',
      amount: 500000,
      date: '2026-11-05',
      description: 'Freela',
      accountId: account.id,
    });
    await api('POST', '/recurrences', {
      type: 'expense',
      description: 'Aluguel',
      amount: 150000,
      frequency: 'monthly',
      dayRule: { kind: 'fixed_day', day: 10 },
      startDate: '2026-10-01',
      accountId: account.id,
    });
    await api('POST', '/installment-plans', {
      description: 'Curso',
      accountId: account.id,
      totalAmount: 90000,
      installments: 3,
      firstDate: '2026-10-01',
      firstDueDate: '2026-11-07',
    });
    // Fatura de outubro já vencida (5000) e a de novembro (20000).
    for (const [amount, date] of [
      [5000, '2026-10-02'],
      [20000, '2026-10-14'],
    ] as const) {
      await api('POST', '/transactions', {
        type: 'expense',
        amount,
        date,
        description: 'Compra',
        cardId: card.id,
      });
    }

    const res = await api('GET', '/projection?months=3');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.startingBalance).toBe(100000);
    const [oct, nov, dec] = body.months;
    // Aluguel de 10/10 ainda previsto e fatura vencida entram no 1º mês.
    expect(oct).toMatchObject({
      month: '2026-10',
      openingBalance: 100000,
      fixedExpenses: 150000,
      invoices: 5000,
      income: 0,
      overdue: 155000,
      closingBalance: -55000,
      negative: true,
    });
    expect(nov).toMatchObject({
      income: 500000,
      fixedExpenses: 150000,
      invoices: 20000,
      debts: 30000,
      committed: 200000,
      free: 300000,
      overdue: 0,
      closingBalance: 245000,
      negative: false,
    });
    expect(dec).toMatchObject({ fixedExpenses: 150000, debts: 30000, closingBalance: 65000 });
    expect((await api('GET', '/projection?months=40')).statusCode).toBe(400);
  });

  it('includes planned transfers crossing includeInTotals boundary and ignores internal ones', async () => {
    const accList = (await api('GET', '/accounts')).json().items as {
      id: string;
      includeInTotals: boolean;
    }[];
    const main = accList.find((a) => a.includeInTotals);
    const reserve = accList.find((a) => !a.includeInTotals);
    if (!main || !reserve) throw new Error('contas base não encontradas');
    const secondIncluded = (
      await api('POST', '/accounts', {
        name: 'Inter',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-01-01',
        includeInTotals: true,
      })
    ).json();
    const secondExcluded = (
      await api('POST', '/accounts', {
        name: 'Caixa',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-01-01',
        includeInTotals: false,
      })
    ).json();

    const beforeProj = (await api('GET', '/projection?months=2')).json();
    const [octBefore, novBefore] = beforeProj.months;

    // Incluída -> fora em outubro (-40000).
    await api('POST', '/transfers', {
      fromAccountId: main.id,
      toAccountId: secondExcluded.id,
      amount: 40000,
      date: '2026-10-25',
      status: 'planned',
      description: 'Juros obra Caixa',
    });
    // Fora -> incluída em novembro (+15000).
    await api('POST', '/transfers', {
      fromAccountId: reserve.id,
      toAccountId: main.id,
      amount: 15000,
      date: '2026-11-10',
      status: 'planned',
      description: 'Resgate reserva',
    });
    // Incluída -> incluída e fora -> fora: ignoradas.
    await api('POST', '/transfers', {
      fromAccountId: main.id,
      toAccountId: secondIncluded.id,
      amount: 99999,
      date: '2026-10-26',
      status: 'planned',
    });
    await api('POST', '/transfers', {
      fromAccountId: reserve.id,
      toAccountId: secondExcluded.id,
      amount: 88888,
      date: '2026-10-26',
      status: 'planned',
    });

    const afterProj = (await api('GET', '/projection?months=2')).json();
    const [octAfter, novAfter] = afterProj.months;
    expect(octAfter.otherExpenses).toBe(octBefore.otherExpenses + 40000);
    expect(octAfter.closingBalance).toBe(octBefore.closingBalance - 40000);
    expect(novAfter.income).toBe(novBefore.income + 15000);
    expect(novAfter.closingBalance).toBe(novBefore.closingBalance - 40000 + 15000);

    // Início acompanha automaticamente (ADR-021).
    const home = (await api('GET', '/dashboard')).json();
    expect(home.forecastBalance).toBe(octAfter.closingBalance);
  });

  it('lists month items with navigation targets in GET /projection/month/:ym', async () => {
    const oct = (await api('GET', '/projection/month/2026-10')).json();
    expect(oct.month).toBe('2026-10');
    expect(
      oct.items.some(
        (i: { kind: string; cardId: string | null }) => i.kind === 'invoice' && Boolean(i.cardId),
      ),
    ).toBe(true);
    expect(oct.items.some((i: { overdue: boolean }) => i.overdue)).toBe(true);

    const nov = (await api('GET', '/projection/month/2026-11')).json();
    expect(nov.items.every((i: { overdue: boolean }) => !i.overdue)).toBe(true);
    expect(
      nov.items.some((i: { installmentPlanId: string | null }) => Boolean(i.installmentPlanId)),
    ).toBe(true);
    expect((await api('GET', '/projection/month/2026-13')).statusCode).toBe(400);
  });

  it('reports coverageGaps on dashboard for pass-through account and clears it after transfer (13.3)', async () => {
    const pass = (
      await api('POST', '/accounts', {
        name: 'Caixa Passagem',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-01-01',
        passThrough: true,
      })
    ).json();
    await api('POST', '/transactions', {
      type: 'expense',
      status: 'planned',
      amount: 48363,
      date: '2026-10-20',
      description: 'Juros de obra',
      accountId: pass.id,
    });

    const dash1 = (await api('GET', '/dashboard')).json();
    const gap = dash1.coverageGaps.find((g: { accountId: string }) => g.accountId === pass.id);
    expect(gap).toMatchObject({
      accountName: 'Caixa Passagem',
      passThrough: true,
      date: '2026-10-20',
      description: 'Juros de obra',
      shortfall: 48363,
    });
    expect(gap.suggestedSourceAccountId).toBeTruthy();

    // Transferência cobre o débito -> some de coverageGaps!
    await api('POST', '/transfers', {
      fromAccountId: gap.suggestedSourceAccountId,
      toAccountId: pass.id,
      amount: 48363,
      date: '2026-10-15',
      description: 'Cobertura juros de obra',
    });
    const dash2 = (await api('GET', '/dashboard')).json();
    expect(
      dash2.coverageGaps.find((g: { accountId: string }) => g.accountId === pass.id),
    ).toBeUndefined();
  });

  it('includes 3-month spot card spend average in future open months when includeCardAverage=true (14.3)', async () => {
    const nu = (
      await api('POST', '/cards', {
        name: 'Cartão Média',
        limitAmount: 500000,
        closingDay: 10,
        dueDay: 20,
      })
    ).json();
    // Compras à vista em julho (R$ 300), agosto (R$ 450) e setembro (R$ 600) -> média R$ 450.
    for (const [date, amount] of [
      ['2026-07-05', 30000],
      ['2026-08-05', 45000],
      ['2026-09-05', 60000],
    ] as const) {
      await api('POST', '/transactions', {
        type: 'expense',
        amount,
        date,
        description: 'Spot',
        cardId: nu.id,
      });
    }

    const base = (await api('GET', '/projection?months=3')).json();
    const withAvg = (await api('GET', '/projection?months=3&includeCardAverage=true')).json();
    expect(withAvg.cardAverageMonthly).toBe(45000);
    // Mês corrente (outubro) não recebe estimativa; novembro e dezembro somam R$ 450.
    expect(withAvg.months[0].invoices).toBe(base.months[0].invoices);
    expect(withAvg.months[1].invoices).toBe(base.months[1].invoices + 45000);
    expect(withAvg.months[2].invoices).toBe(base.months[2].invoices + 45000);

    const novDetail = (
      await api('GET', '/projection/month/2026-11?includeCardAverage=true')
    ).json();
    expect(novDetail.items.some((i: { estimated?: boolean }) => i.estimated)).toBe(true);
  });
});
