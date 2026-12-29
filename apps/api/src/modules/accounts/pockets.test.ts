import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('account pockets / caixinhas (13.1)', () => {
  let drop: () => Promise<void>;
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
        email: 'samuel-pockets@ex.com',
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

  it('creates pockets under a parent, enforces 1-level + includeInTotals inheritance, tracks goal balance, and learns reserve_move in import', async () => {
    const nubank = (
      await api('POST', '/accounts', {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
        includeInTotals: true,
      })
    ).json();

    // Cria caixinha mesmo tentando mandar includeInTotals: false -> herda true da mãe.
    const reserva = (
      await api('POST', '/accounts', {
        name: 'Reserva',
        type: 'savings',
        initialBalance: 50000,
        initialDate: '2026-10-01',
        parentAccountId: nubank.id,
        includeInTotals: false,
      })
    ).json();
    expect(reserva.parentAccountId).toBe(nubank.id);
    expect(reserva.includeInTotals).toBe(true);

    // Não permite caixinha dentro de caixinha (2º nível).
    const nested = await api('POST', '/accounts', {
      name: 'Sub-caixinha',
      type: 'savings',
      initialBalance: 0,
      initialDate: '2026-10-01',
      parentAccountId: reserva.id,
    });
    expect(nested.statusCode).toBe(400);

    // Saldo da mãe: disponível = 1000, guardado = 500, total = 1500; dashboard não conta em dobro (1500).
    const nuAfter = (await api('GET', `/accounts/${nubank.id}`)).json();
    expect(nuAfter).toMatchObject({
      balance: 100000,
      reservedBalance: 50000,
      totalBalance: 150000,
    });
    expect((await api('GET', '/dashboard')).json().balance).toBe(150000);

    // Guardar R$ 200 via POST /transfers: disponível 800, guardado 700, total 1500.
    await api('POST', '/transfers', {
      fromAccountId: nubank.id,
      toAccountId: reserva.id,
      amount: 20000,
      date: '2026-10-05',
      description: 'Guardar na reserva',
    });
    expect((await api('GET', `/accounts/${nubank.id}`)).json()).toMatchObject({
      balance: 80000,
      reservedBalance: 70000,
      totalBalance: 150000,
    });
    expect((await api('GET', '/dashboard')).json().balance).toBe(150000);

    // Meta vinculada à caixinha com trackAccountBalance = true acompanha o saldo (70000).
    const goal = (
      await api('POST', '/goals', {
        name: 'Fundo de emergência',
        targetAmount: 200000,
        accountId: reserva.id,
        trackAccountBalance: true,
      })
    ).json();
    expect(goal).toMatchObject({ trackAccountBalance: true, saved: 70000, remaining: 130000 });
    expect((await api('POST', `/goals/${goal.id}/deposit`, { amount: 1000 })).statusCode).toBe(400);

    // Segunda caixinha: importação de `reserve_move` com nome "Viagem" sugere a caixinha Viagem,
    // e após importar "Aplicação RDB" para Reserva, lembra Reserva na próxima importação.
    const viagem = (
      await api('POST', '/accounts', {
        name: 'Viagem',
        type: 'savings',
        initialBalance: 0,
        initialDate: '2026-10-01',
        parentAccountId: nubank.id,
      })
    ).json();
    const csv1 = [
      'Data;Descrição;Valor',
      '06/10/2026;Dinheiro guardado - Viagem;-100,00',
      '07/10/2026;Aplicação RDB;-150,00',
    ].join('\n');
    const pre1 = (
      await api('POST', '/import/preview', { accountId: nubank.id, format: 'csv', content: csv1 })
    ).json();
    expect(pre1.rows[0].classification).toMatchObject({
      kind: 'reserve_move',
      targetAccountId: viagem.id,
    });
    expect(pre1.rows[1].classification).toMatchObject({
      kind: 'reserve_move',
      targetAccountId: null,
    });

    // Usuário escolhe "Reserva" para "Aplicação RDB" e importa.
    await api('POST', '/import/commit', {
      accountId: nubank.id,
      items: [{ ...pre1.rows[1], transferAccountId: reserva.id }],
    });
    // Meta atualizou sozinha para 700 + 150 = 850!
    const goalsList = (await api('GET', '/goals')).json().items;
    expect(goalsList[0].saved).toBe(85000);

    // Próxima importação com "Aplicação RDB" já lembra a caixinha Reserva!
    const csv2 = ['Data;Descrição;Valor', '10/10/2026;Aplicação RDB;-50,00'].join('\n');
    const pre2 = (
      await api('POST', '/import/preview', { accountId: nubank.id, format: 'csv', content: csv2 })
    ).json();
    expect(pre2.rows[0].classification).toMatchObject({
      kind: 'reserve_move',
      targetAccountId: reserva.id,
    });

    // Mudar includeInTotals da mãe propaga para as caixinhas!
    await api('PATCH', `/accounts/${nubank.id}`, { includeInTotals: false });
    expect((await api('GET', `/accounts/${reserva.id}`)).json().includeInTotals).toBe(false);
    expect((await api('GET', `/accounts/${viagem.id}`)).json().includeInTotals).toBe(false);
  });
});

