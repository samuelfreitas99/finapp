import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('commitments API (14.2)', () => {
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
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-10-15' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'samuel-commitments@ex.com',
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

  it('aggregates invoices (with installments inside), carnês, recurrences and overdue items by month', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-01-01',
      })
    ).json();
    const card = (
      await api('POST', '/cards', {
        name: 'Nubank Cartão',
        limitAmount: 500000,
        closingDay: 10,
        dueDay: 20,
        paymentAccountId: acc.id,
      })
    ).json();

    // Parcelamento no cartão (2x R$ 150 em out e nov).
    await api('POST', '/installment-plans', {
      description: 'Fone',
      cardId: card.id,
      installmentAmount: 15000,
      installments: 2,
      anchorInvoiceMonth: '2026-10',
    });
    // Carnê na conta (2x R$ 200).
    await api('POST', '/installment-plans', {
      description: 'Curso',
      accountId: acc.id,
      totalAmount: 40000,
      installments: 2,
      firstDate: '2026-10-01',
      firstDueDate: '2026-10-22',
    });
    // Despesa fixa na conta (vencida em 10/10).
    await api('POST', '/recurrences', {
      type: 'expense',
      description: 'Internet',
      amount: 12000,
      frequency: 'monthly',
      dayRule: { kind: 'fixed_day', day: 10 },
      startDate: '2026-10-01',
      accountId: acc.id,
    });

    const res = (await api('GET', '/commitments?from=2026-10&to=2026-11')).json();
    expect(res.overdue.map((i: { description: string }) => i.description)).toEqual(['Internet']);
    expect(res.months.map((m: { month: string }) => m.month)).toEqual(['2026-10', '2026-11']);

    const oct = res.months[0];
    const inv = oct.items.find((i: { kind: string }) => i.kind === 'invoice');
    expect(inv).toMatchObject({
      cardId: card.id,
      invoiceMonth: '2026-10',
      amount: 15000,
      status: 'upcoming',
    });
    expect(inv.installments).toHaveLength(1);
    expect(inv.installments[0].description).toContain('Fone');
    expect(oct.items.some((i: { kind: string }) => i.kind === 'installment')).toBe(true);
    expect(oct.items.some((i: { kind: string }) => i.kind === 'recurrence')).toBe(true);
  });
});

