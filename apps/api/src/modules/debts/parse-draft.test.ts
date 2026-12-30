import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import type { Db } from '../../db/client';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('parse-draft endpoints (integration)', () => {
  let drop: () => Promise<void>;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let nubankId: string;
  let reservaId: string;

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
    app = buildApp({ db, auth, appUrl, today: () => '2026-12-30' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'S',
        email: 'draft@ex.com',
        password: 'senha-forte-1',
        inviteCode: await createAdminInvite(temp.url),
      },
    });
    const raw = res.headers['set-cookie'];
    cookie = (Array.isArray(raw) ? raw : [String(raw)]).map((c) => c.split(';')[0]).join('; ');
    spaceId = (await call('GET', '/api/me')).json().activeSpaceId as string;
    nubankId = (
      await call('POST', `/api/spaces/${spaceId}/accounts`, {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-12-01',
      })
    ).json().id;
    reservaId = (
      await call('POST', `/api/spaces/${spaceId}/accounts`, {
        name: 'Caixinha Emergência',
        type: 'savings',
        isReserve: true,
        initialBalance: 0,
        initialDate: '2026-12-01',
      })
    ).json().id;
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  const call = (method: 'GET' | 'POST', url: string, payload?: unknown) =>
    app.inject({
      method,
      url,
      headers: { cookie, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  it('parses debt draft and matches account without persisting', async () => {
    const res = await call('POST', `/api/spaces/${spaceId}/debts/parse-draft`, {
      text: 'Empréstimo Nubank 10 mil em 24x juros de 1,9% ao mês dia 15',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      kind: 'bank_loan',
      direction: 'i_owe',
      institution: 'Nubank',
      system: 'price',
      principal: 1_000_000,
      installments: 24,
      matchedAccountId: nubankId,
    });
    expect((await call('GET', `/api/spaces/${spaceId}/debts`)).json().items).toHaveLength(0);
  });

  it('parses recurrence draft and matches accounts/categories without persisting', async () => {
    const res = await call('POST', `/api/spaces/${spaceId}/recurrences/parse-draft`, {
      text: 'Guardo R$ 500 do Nubank para a reserva todo dia 10',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      type: 'transfer',
      amount: 50_000,
      matchedAccountId: nubankId,
      matchedToAccountId: reservaId,
    });
    expect((await call('GET', `/api/spaces/${spaceId}/recurrences`)).json().items).toHaveLength(0);
  });
});
