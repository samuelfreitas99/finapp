import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { transactions } from '../../db/schema';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('catch-up API (integration)', () => {
  let drop: () => Promise<void>;
  let db: Awaited<ReturnType<typeof createTempDb>>['db'];
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;

  type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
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
    db = temp.db;
    const auth = createAuth({
      db: temp.db,
      secret: 'test-secret-test-secret-test-secret-00',
      appUrl,
      production: false,
    });
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-28' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'samuel-catchup@ex.com',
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

  it('lists stale accounts, unpaid invoices, overdue planned by month, and clears everything without manual SQL (12.6)', async () => {
    const nubank = (
      await api('POST', '/accounts', {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 500000,
        initialDate: '2026-10-01',
      })
    ).json();
    const caixa = (
      await api('POST', '/accounts', {
        name: 'Caixa',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();

    // 2 lançamentos antigos na Nubank (maior atividade) e 1 na Caixa (conta de passagem).
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 5000,
      date: '2026-11-05',
      description: 'Mercado',
      accountId: nubank.id,
    });
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 3000,
      date: '2026-11-07',
      description: 'Padaria',
      accountId: nubank.id,
    });
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 1000,
      date: '2026-11-01',
      description: 'Tarifa',
      accountId: caixa.id,
    });

    // Cartão sem conta de pagamento + fatura fechada sem pagamento em dez/2026.
    const card = (
      await api('POST', '/cards', {
        name: 'Mercado Pago',
        limitAmount: 200000,
        closingDay: 5,
        dueDay: 12,
      })
    ).json();
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 40000,
      date: '2026-11-20',
      description: 'Compra MP',
      cardId: card.id,
    });
    // Marca compra do cartão e lançamento da conta como importados para validar selos no /em-dia.
    const cardTxRows = (await api('GET', `/transactions?cardId=${card.id}`)).json().items as {
      id: string;
    }[];
    if (cardTxRows[0]) {
      await db
        .update(transactions)
        .set({ importKey: 'imp-card-1' })
        .where(eq(transactions.id, cardTxRows[0].id));
    }
    const nuTxRows = (await api('GET', `/transactions?accountId=${nubank.id}`)).json().items as {
      id: string;
      date: string;
    }[];
    if (nuTxRows[0]) {
      await db
        .update(transactions)
        .set({ importKey: 'imp-nu-1' })
        .where(eq(transactions.id, nuTxRows[0].id));
    }

    // Previstos vencidos em nov e dez + conta de luz variável em dez/2026.
    const novTx = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'planned',
        amount: 48363,
        date: '2026-11-10',
        description: 'Juros de obra Nov',
        accountId: caixa.id,
      })
    ).json();
    const decTx = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'planned',
        amount: 48363,
        date: '2026-12-10',
        description: 'Juros de obra Dez',
        accountId: caixa.id,
      })
    ).json();
    await api('POST', '/recurrences', {
      type: 'expense',
      description: 'Energia elétrica',
      amount: 18000,
      frequency: 'monthly',
      dayRule: { kind: 'fixed_day', day: 20 },
      startDate: '2026-12-01',
      accountId: nubank.id,
      variableAmount: true,
    });

    const status1 = (await api('GET', '/catch-up')).json();
    expect(status1.needsCatchUp).toBe(true);
    expect(status1.appStaleDays).toBe(51);
    // Conta de passagem (Caixa) sugerida antes da principal (Nubank).
    expect(status1.accounts.map((a: { id: string }) => a.id)).toEqual([caixa.id, nubank.id]);
    expect(status1.cardsWithoutPaymentAccount).toEqual([
      { cardId: card.id, cardName: 'Mercado Pago' },
    ]);
    expect(status1.unpaidInvoices).toHaveLength(1);
    expect(status1.unpaidInvoices[0]).toMatchObject({
      cardId: card.id,
      referenceMonth: '2026-12',
      remaining: 40000,
      importedItemsCount: 1,
    });
    const aiSummary = (await api('GET', '/catch-up/summary-ai')).json();
    expect(aiSummary.summary).toContain('Mercado Pago (2026-12)');
    expect(status1.unpaidInvoices[0].lastImportedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const nuStatus = status1.accounts.find((a: { id: string }) => a.id === nubank.id);
    expect(nuStatus.lastImportedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(nuStatus.lastImportedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(status1.overdueByMonth.map((m: { month: string }) => m.month)).toEqual([
      '2026-11',
      '2026-12',
    ]);
    expect(status1.variableEntries).toHaveLength(1);
    expect(status1.variableEntries[0].description).toBe('Energia elétrica');
    const varId = status1.variableEntries[0].id as string;

    // 1) Define conta de pagamento do cartão e paga a fatura.
    await api('PATCH', `/cards/${card.id}`, { paymentAccountId: nubank.id });
    await api('POST', `/cards/${card.id}/invoices/2026-12/payments`, {
      accountId: nubank.id,
      amount: 40000,
      date: '2026-12-12',
    });

    // 2) Confirma os previstos vencidos em lote.
    const batch = (
      await api('POST', '/catch-up/settle-batch', { ids: [novTx.id, decTx.id, varId] })
    ).json();
    expect(batch.confirmed).toBe(3);

    // 3) Confere o saldo de hoje nas duas contas (grava last_reconciled_at = 2026-12-28).
    const nuBal = (await api('GET', `/accounts/${nubank.id}`)).json().balance as number;
    const cxBal = (await api('GET', `/accounts/${caixa.id}`)).json().balance as number;
    await api('POST', '/import/balance-check', {
      accountId: nubank.id,
      bankBalance: nuBal,
      date: '2026-12-28',
    });
    await api('POST', '/import/balance-check', {
      accountId: caixa.id,
      bankBalance: cxBal,
      date: '2026-12-28',
    });

    // Tudo zerado!
    const status2 = (await api('GET', '/catch-up')).json();
    expect(status2.needsCatchUp).toBe(false);
    expect(status2.totalPending).toBe(0);
    expect(status2.appStaleDays).toBe(0);
  });
});
