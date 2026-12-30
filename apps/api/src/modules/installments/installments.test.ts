import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { settleDueCardItems } from '../../jobs/card-items';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';
const TODAY = '2026-10-15';

describe.skipIf(!testDatabaseUrl)('installment plans API (integration)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let cardId: string;
  let accountId: string;
  let testDb: Awaited<ReturnType<typeof createTempDb>>['db'];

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

  const invoice = async (month: string) =>
    (await api('GET', `/cards/${cardId}/invoices/${month}`)).json();

  it('previews and creates a card plan, one installment per invoice (RN 5.1, 5.2)', async () => {
    const body = {
      description: 'Geladeira',
      cardId,
      totalAmount: 10000,
      installments: 3,
      firstDate: '2026-10-14',
    };
    const preview = (await api('POST', '/installment-plans/preview', body)).json();
    expect(preview.items).toEqual([
      { number: 1, amount: 3334, date: '2026-10-14', invoiceMonth: '2026-11' },
      { number: 2, amount: 3333, date: '2026-11-14', invoiceMonth: '2026-12' },
      { number: 3, amount: 3333, date: '2026-12-14', invoiceMonth: '2027-01' },
    ]);

    const created = await api('POST', '/installment-plans', body);
    expect(created.statusCode).toBe(201);
    const plan = created.json();
    expect(plan).toMatchObject({
      status: 'active',
      totalAmount: 10000,
      summary: { paidCount: 0, remainingCount: 3, remainingAmount: 10000 },
      next: { number: 1, amount: 3334, invoiceMonth: '2026-11' },
    });
    expect(plan.entries.map((e: { description: string }) => e.description)).toEqual([
      'Geladeira (1/3)',
      'Geladeira (2/3)',
      'Geladeira (3/3)',
    ]);
    expect((await invoice('2026-12')).items).toBe(3333);

    const first = plan.entries[0];
    expect((await api('PATCH', `/transactions/${first.id}`, { amount: 1 })).json().error.code).toBe(
      'installment_locked',
    );
    expect((await api('DELETE', `/transactions/${first.id}`)).json().error.code).toBe(
      'installment_locked',
    );
    expect(
      (await api('PATCH', `/transactions/${first.id}`, { description: 'Geladeira nova (1/3)' }))
        .statusCode,
    ).toBe(200);
  });

  it('registers a plan already in progress (RN 5.3)', async () => {
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Notebook',
        cardId,
        installmentAmount: 25000,
        installments: 10,
        startInstallment: 4,
        firstDate: '2026-07-10',
      })
    ).json();
    expect(plan.totalAmount).toBe(250000);
    expect(plan.entries).toHaveLength(7);
    expect(plan.next).toMatchObject({ number: 4, invoiceMonth: '2026-11' });
    expect(plan.entries[0].date).toBe('2026-10-10');
  });

  it('anticipates the last installments with a present value discount (RN 5.5)', async () => {
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'TV',
        cardId,
        totalAmount: 60000,
        installments: 6,
        firstDate: '2026-10-14',
      })
    ).json();
    const before = (await invoice('2026-11')).items;
    const res = await api('POST', `/installment-plans/${plan.id}/anticipate`, {
      count: 2,
      discount: { monthlyRate: 0.02 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      discount: 1704,
      moved: [
        { number: 5, fromMonth: '2027-03', months: 4 },
        { number: 6, fromMonth: '2027-04', months: 5 },
      ],
    });
    const moved = res.json().entries.filter((e: { anticipated: boolean }) => e.anticipated);
    expect(moved).toHaveLength(2);
    expect((await invoice('2026-11')).items).toBe(before + 20000 - 1704);
    expect(
      (await api('POST', `/installment-plans/${plan.id}/anticipate`, { count: 5 })).json().error
        .code,
    ).toBe('invalid_anticipation');
  });

  it('cancels a card plan, refunding billed installments when asked (RN 5.4)', async () => {
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Sofá',
        cardId,
        totalAmount: 3000,
        installments: 3,
        firstDate: '2026-09-01',
      })
    ).json();
    expect(plan.entries.map((e: { status: string }) => e.status)).toEqual([
      'settled',
      'settled',
      'planned',
    ]);
    const nov = (await invoice('2026-11')).items;
    const res = await api('POST', `/installment-plans/${plan.id}/cancel`, { refundBilled: true });
    expect(res.json()).toMatchObject({ status: 'cancelled', next: null });
    expect(res.json().entries).toHaveLength(2);
    // Parcela de novembro cancelada (−1000) e estorno das duas já faturadas (−2000).
    expect((await invoice('2026-11')).items).toBe(nov - 1000 - 2000);
    expect((await api('POST', `/installment-plans/${plan.id}/cancel`, {})).statusCode).toBe(400);
  });

  it('handles plans outside the card (carnê/boleto) with business-day adjustment', async () => {
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Curso',
        accountId,
        totalAmount: 30000,
        installments: 2,
        firstDate: '2026-10-01',
        firstDueDate: '2026-11-07',
        adjust: 'next',
      })
    ).json();
    // 07/11/2026 é sábado: vence na segunda, 09/11.
    expect(
      plan.entries.map((e: { date: string; status: string; accountId: string }) => [
        e.date,
        e.status,
        e.accountId,
      ]),
    ).toEqual([
      ['2026-11-09', 'planned', accountId],
      ['2026-12-07', 'planned', accountId],
    ]);

    await api('POST', `/transactions/${plan.entries[0].id}/settle`, { date: '2026-10-15' });
    const after = (await api('GET', `/installment-plans/${plan.id}`)).json();
    expect(after.summary).toMatchObject({ paidCount: 1, remainingCount: 1 });
    expect(
      (await api('POST', `/installment-plans/${plan.id}/anticipate`, { count: 1 })).json().error
        .code,
    ).toBe('not_a_card_plan');

    const cancelled = (await api('POST', `/installment-plans/${plan.id}/cancel`, {})).json();
    expect(cancelled.entries).toHaveLength(1);
    expect(cancelled.status).toBe('cancelled');

    const active = (await api('GET', '/installment-plans?status=active')).json().items;
    expect(active.map((p: { description: string }) => p.description).sort()).toEqual([
      'Geladeira',
      'Notebook',
      'TV',
    ]);
  });

  it('settles card items on their date and keeps them out of the overdue count (ADR-020)', async () => {
    // Fechamento dia 3: a parcela 2 (data 15/11) cai na fatura de dezembro (vence 10/12).
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Colher',
        cardId,
        totalAmount: 9000,
        installments: 4,
        firstDate: '2026-10-15',
      })
    ).json();
    const planned = (items: { status: string }[]) => items.filter((e) => e.status === 'planned');
    expect(planned(plan.entries).length).toBeGreaterThan(0);

    // Sem o job, itens de cartão com data passada não podem contar como vencidos.
    const before = (await api('GET', '/dashboard?month=2026-10')).json();
    expect(before.upcoming.every((t: { cardId: string | null }) => !t.cardId)).toBe(true);

    const settled = await settleDueCardItems(testDb, '2026-11-20');
    expect(settled).toBeGreaterThanOrEqual(1);
    expect(await settleDueCardItems(testDb, '2026-11-20')).toBe(0); // idempotente

    const after = (await api('GET', `/installment-plans/${plan.id}`)).json();
    const byNumber = (n: number) =>
      after.entries.find((e: { installmentNumber: number }) => e.installmentNumber === n);
    expect(byNumber(2).status).toBe('settled');
    expect(byNumber(3).status).toBe('planned'); // data 15/12, ainda não chegou
  });

  it('validates the plan body', async () => {
    const base = { description: 'X', installments: 2, firstDate: '2026-10-01' };
    const bad = (body: Record<string, unknown>) =>
      api('POST', '/installment-plans/preview', { ...base, ...body });
    expect((await bad({ cardId, totalAmount: 1, installmentAmount: 1 })).statusCode).toBe(400);
    expect((await bad({ cardId, accountId, totalAmount: 1 })).statusCode).toBe(400);
    expect((await bad({ accountId, totalAmount: 1 })).statusCode).toBe(400); // sem vencimento
    expect((await bad({ cardId, totalAmount: 100, startInstallment: 3 })).statusCode).toBe(400);
  });

  it('anchors ongoing card plans to an explicit invoice and edits/replans with preview (ADR-022)', async () => {
    // Reproduz o caso Mercado Pago: fecha dia 5, vence dia 13; TODAY = 2026-10-15.
    const mp = (
      await api('POST', '/cards', {
        name: 'Mercado Pago',
        limitAmount: 300000,
        closingDay: 5,
        dueDay: 13,
        paymentAccountId: accountId,
      })
    ).json();

    // Cadastra em andamento ancorando explicitamente a parcela 2 na fatura de outubro (já fechada).
    const created = await api('POST', '/installment-plans', {
      description: 'Parafusadeira',
      cardId: mp.id,
      installmentAmount: 1349,
      installments: 4,
      startInstallment: 2,
      anchorInvoiceMonth: '2026-10',
    });
    expect(created.statusCode).toBe(201);
    const plan = created.json();
    expect(
      plan.entries.map((e: { installmentNumber: number; invoiceMonth: string }) => [
        e.installmentNumber,
        e.invoiceMonth,
      ]),
    ).toEqual([
      [2, '2026-10'],
      [3, '2026-11'],
      [4, '2026-12'],
    ]);

    // Paga a fatura de outubro para testar o aviso de fatura já paga na prévia.
    await api('POST', `/cards/${mp.id}/invoices/2026-10/payments`, { date: '2026-10-13' });

    // Prévia movendo a parcela 2 para novembro + mudando valor futuro: avisa que outubro (paga) muda.
    const preview = (
      await api('PATCH', `/installment-plans/${plan.id}?preview=1`, {
        anchor: { number: 2, invoiceMonth: '2026-11' },
        futureAmount: 1500,
      })
    ).json();
    expect(preview.paidWarning).toBe(true);
    expect(
      preview.impacts.find((i: { referenceMonth: string }) => i.referenceMonth === '2026-10'),
    ).toMatchObject({ beforeTotal: 1349, afterTotal: 0, paidWarning: true });

    // Aplica descrição + reposicionamento para 2 em novembro + valor futuro 1500.
    const edited = (
      await api('PATCH', `/installment-plans/${plan.id}`, {
        description: 'Parafusadeira Bosch',
        anchor: { number: 2, invoiceMonth: '2026-11' },
        futureAmount: 1500,
      })
    ).json();
    expect(edited.description).toBe('Parafusadeira Bosch');
    expect(
      edited.entries.map(
        (e: {
          installmentNumber: number;
          invoiceMonth: string;
          amount: number;
          description: string;
        }) => [e.installmentNumber, e.invoiceMonth, e.amount, e.description],
      ),
    ).toEqual([
      [2, '2026-11', 1349, 'Parafusadeira Bosch (2/4)'], // estava em fatura paga (out), mantém valor
      [3, '2026-12', 1500, 'Parafusadeira Bosch (3/4)'], // estava aberta (nov), atualiza valor
      [4, '2027-01', 1500, 'Parafusadeira Bosch (4/4)'], // estava futura (dez), atualiza valor
    ]);
  });

  it('settles anticipated installments today and keeps categoryId on discount/refund', async () => {
    const cat = (
      await api('POST', '/categories', { name: 'Eletrônicos Antec', kind: 'expense' })
    ).json();
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Fone',
        cardId,
        categoryId: cat.id,
        totalAmount: 30000,
        installments: 3,
        firstDate: '2026-10-10',
      })
    ).json();

    const antec = (
      await api('POST', `/installment-plans/${plan.id}/anticipate`, {
        count: 1,
        discount: { amount: 500 },
      })
    ).json();
    const movedEntry = antec.entries.find(
      (e: { installmentNumber: number }) => e.installmentNumber === 3,
    );
    expect(movedEntry.status).toBe('settled');
    expect(movedEntry.date).toBe(TODAY);

    const openInv = await invoice('2026-11');
    const discountTx = openInv.entries.find((e: { description: string }) =>
      e.description.startsWith('Desconto antecipação: Fone'),
    );
    expect(discountTx.categoryId).toBe(cat.id);

    // Relatório da fatura aberta já inclui a parcela antecipada e abate o desconto.
    const report = (
      await api('GET', '/reports/by-category?kind=expense&from=2026-11&to=2026-11')
    ).json();
    const catRow = report.items.find((i: { id: string }) => i.id === cat.id);
    expect(catRow.amount).toBe(10000 + 10000 - 500);
  });
});
