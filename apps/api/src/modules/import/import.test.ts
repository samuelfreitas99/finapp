import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';
const TODAY = '2026-10-15';

describe.skipIf(!testDatabaseUrl)('import API (integration)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;
  let accountId: string;
  let market: string;
  let salary: string;

  type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
  const api = (method: Method, path: string, payload?: unknown) =>
    app.inject({
      method,
      url: `/api/spaces/${spaceId}${path}`,
      headers: { cookie, origin: appUrl },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });

  const OFX = `<OFX><BANKTRANLIST>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261003<TRNAMT>-45.90<FITID>a1<MEMO>COMPRA MERCADO SOL</STMTTRN>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261005<TRNAMT>3500.00<FITID>b2<MEMO>SALARIO EMPRESA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261006<TRNAMT>-80.00<FITID>c3<MEMO>PADARIA</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20251231<TRNAMT>-10.00<FITID>d4<MEMO>ANTIGO</STMTTRN>
</BANKTRANLIST></OFX>`;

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
    accountId = (
      await api('POST', '/accounts', {
        name: 'Conta',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-01-01',
      })
    ).json().id;
    const expense = (await api('GET', '/categories?kind=expense')).json().items;
    const income = (await api('GET', '/categories?kind=income')).json().items;
    market = expense[0].id;
    salary = income[0].id;
  });

  afterAll(async () => {
    await app?.close();
    await drop?.();
  });

  const preview = (content: string, format = 'ofx') =>
    api('POST', '/import/preview', { accountId, format, content });

  it('previews an OFX statement and flags rows before the account start', async () => {
    const res = await preview(OFX);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.counts).toEqual({ total: 4, exact: 0, possible: 0, ready: 3, matched: 0 });
    expect(body.rows[0]).toMatchObject({ type: 'expense', amount: 4590, importKey: 'fit:a1' });
    expect(body.rows[1]).toMatchObject({ type: 'income', amount: 350000 });
    expect(body.rows[3].beforeInitialDate).toBe(true);
  });

  it('rejects unreadable files with a helpful message', async () => {
    const res = await preview('foo;bar\n1;2', 'csv');
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('invalid_statement');
    expect(res.json().error.message).toMatch(/foo, bar/);
  });

  it('imports once, remembers the category rule and skips repeats', async () => {
    const rows = (await preview(OFX)).json().rows as {
      date: string;
      type: string;
      amount: number;
      description: string;
      importKey: string;
    }[];
    const items = rows.slice(0, 3).map((r) => ({
      ...r,
      categoryId: r.description.includes('MERCADO') ? market : r.type === 'income' ? salary : null,
      saveRule: r.description.includes('MERCADO'),
    }));
    const done = await api('POST', '/import/commit', { accountId, items });
    expect(done.statusCode).toBe(200);
    expect(done.json()).toEqual({
      created: 3,
      confirmed: 0,
      linked: 0,
      skipped: 0,
      rulesCreated: 1,
      newInitialDate: null,
    });

    const txs = (await api('GET', '/transactions?limit=50')).json().items as {
      description: string;
      status: string;
      categoryId: string | null;
    }[];
    expect(txs).toHaveLength(3);
    expect(txs.every((t) => t.status === 'settled')).toBe(true);

    const again = await preview(OFX);
    expect(again.json().counts).toMatchObject({ exact: 3, ready: 0 });
    const twice = await api('POST', '/import/commit', { accountId, items });
    expect(twice.json()).toEqual({
      created: 0,
      confirmed: 0,
      linked: 0,
      skipped: 3,
      rulesCreated: 0,
      newInitialDate: null,
    });
  });

  it('applies saved rules on the next preview, per kind', async () => {
    const csv =
      'Data;Descrição;Valor\n10/10/2026;Compra Mercado Sol 99;-12,00\n10/10/2026;Mercado Sol estorno;12,00';
    const rows = (await preview(csv, 'csv')).json().rows;
    expect(rows[0]).toMatchObject({ type: 'expense', categoryId: market });
    // A regra é de despesa: a receita com o mesmo trecho não recebe a categoria.
    expect(rows[1]).toMatchObject({ type: 'income', categoryId: null });
  });

  it('links a hand-entered transaction instead of duplicating it', async () => {
    const manual = await api('POST', '/transactions', {
      type: 'expense',
      status: 'settled',
      amount: 3300,
      date: '2026-10-12',
      description: 'Almoço',
      accountId,
    });
    expect(manual.statusCode, manual.body).toBe(201);
    const csv = 'Data;Descrição;Valor\n13/10/2026;ALMOCO RESTAURANTE;-33,00';
    const rows = (await preview(csv, 'csv')).json().rows;
    expect(rows[0].duplicate).toBeNull();
    expect(rows[0].match).toMatchObject({
      id: manual.json().id,
      kind: 'settled',
      description: 'Almoço',
    });
    const res = (
      await api('POST', '/import/commit', {
        accountId,
        items: [{ ...rows[0], matchId: rows[0].match.id }],
      })
    ).json();
    expect(res).toMatchObject({ created: 0, linked: 1, confirmed: 0 });
    // Importar o mesmo extrato de novo: agora é reconhecido na hora.
    expect((await preview(csv, 'csv')).json().rows[0].duplicate).toBe('exact');
  });

  it('confirms planned items (salary, debt installment) with the real amount and date', async () => {
    const salary = await api('POST', '/transactions', {
      type: 'income',
      status: 'planned',
      amount: 500000,
      date: '2026-10-07',
      description: 'Salário',
      accountId,
    });
    expect(salary.statusCode, salary.body).toBe(201);
    const debt = (
      await api('POST', '/debts', {
        name: 'Empréstimo extrato',
        kind: 'bank_loan',
        paymentAccountId: accountId,
        phases: [
          {
            system: 'fixed',
            installments: 1,
            installmentAmount: 30000,
            firstDueDate: '2026-10-09',
          },
        ],
      })
    ).json();
    const csv = [
      'Data;Descrição;Valor',
      '05/10/2026;PAGTO SALARIO EMPRESA;5000,00',
      '09/10/2026;DEBITO EMPRESTIMO;-300,00',
      '09/10/2026;OUTRA COISA;-12,00',
    ].join('\n');
    const preview1 = (await preview(csv, 'csv')).json();
    const [sal, loan, other] = preview1.rows;
    expect(sal.match).toMatchObject({ id: salary.json().id, kind: 'planned' });
    expect(loan.match).toMatchObject({ kind: 'planned', amount: 30000 });
    expect(other.match).toBeNull();
    expect(preview1.counts.matched).toBe(2);

    const res = (
      await api('POST', '/import/commit', {
        accountId,
        items: preview1.rows.map((r: { match: { id: string } | null }) => ({
          ...r,
          matchId: r.match?.id ?? null,
        })),
      })
    ).json();
    expect(res).toMatchObject({ created: 1, confirmed: 2, linked: 0 });
    const tx = (await api('GET', `/transactions/${salary.json().id}`)).json();
    expect(tx).toMatchObject({ status: 'settled', date: '2026-10-05', amount: 500000 });
    expect((await api('GET', `/debts/${debt.id}`)).json().status).toBe('paid_off');
  });

  it('confirms a booklet installment paid late with interest (different amount)', async () => {
    const debt = (
      await api('POST', '/debts', {
        name: 'Entrada construtora',
        kind: 'other',
        paymentAccountId: accountId,
        phases: [
          {
            system: 'fixed',
            installments: 2,
            installmentAmount: 50000,
            firstDueDate: '2026-10-01',
          },
        ],
      })
    ).json();
    // Pago 8 dias depois, com R$ 10 de juros.
    const csv = 'Data;Descrição;Valor\n09/10/2026;PAGTO BOLETO CONSTRUTORA;-510,00';
    const pre = (await preview(csv, 'csv')).json();
    expect(pre.rows[0].match).toMatchObject({ kind: 'planned', amount: 50000 });
    await api('POST', '/import/commit', {
      accountId,
      items: [{ ...pre.rows[0], matchId: pre.rows[0].match.id }],
    });
    const after = (await api('GET', `/debts/${debt.id}`)).json();
    expect(after.installments[0]).toMatchObject({ status: 'paid', paidAmount: 51000 });
    expect(after.installments[1].status).toBe('pending');
  });

  it('imports a card invoice CSV into the chosen invoice, without duplicating', async () => {
    const cardId = (
      await api('POST', '/cards', {
        name: 'Nubank',
        limitAmount: 1000000,
        closingDay: 3,
        dueDay: 10,
      })
    ).json().id;
    // Parcelado e compra feita à mão que já estão na fatura de novembro.
    await api('POST', '/installment-plans', {
      description: 'Geladeira',
      cardId,
      totalAmount: 10000,
      installments: 3,
      firstDate: '2026-10-14',
    });
    const manual = await api('POST', '/transactions', {
      type: 'expense',
      amount: 5290,
      date: '2026-10-12',
      description: 'Mercado',
      cardId,
    });
    expect(manual.statusCode, manual.body).toBe(201);

    // Fatura do Nubank: compra positiva, pagamento negativo; datas da compra original.
    const csv = [
      'date,title,amount',
      '2026-10-14,Geladeira - Parcela 1/3,33.34',
      '2026-10-12,Mercado Sol,52.90',
      '2026-10-13,Farmacia,20.00',
      '2026-10-05,Pagamento recebido,-500.00',
    ].join('\n');
    const body = { cardId, invoiceMonth: '2026-11', format: 'csv', content: csv, invert: true };
    const pre = (await api('POST', '/import/preview', body)).json();
    expect(pre.counts).toMatchObject({ total: 4, matched: 2, ready: 3 });
    const [plan, market, pharmacy, payment] = pre.rows;
    expect(plan).toMatchObject({ type: 'expense', amount: 3334, match: { kind: 'settled' } });
    expect(market.match).toMatchObject({ id: manual.json().id, kind: 'settled' });
    expect(pharmacy).toMatchObject({ type: 'expense', amount: 2000, match: null });
    expect(payment).toMatchObject({ invoicePayment: true, match: null });

    const res = (
      await api('POST', '/import/commit', {
        cardId,
        invoiceMonth: '2026-11',
        items: pre.rows
          .filter((r: { invoicePayment: boolean }) => !r.invoicePayment)
          .map((r: { match: { id: string } | null }) => ({ ...r, matchId: r.match?.id ?? null })),
      })
    ).json();
    expect(res).toMatchObject({ created: 1, linked: 2, confirmed: 0 });
    const invoice = (await api('GET', `/cards/${cardId}/invoices/2026-11`)).json();
    expect(invoice.total).toBe(3334 + 5290 + 2000);

    const again = (await api('POST', '/import/preview', body)).json();
    expect(again.counts).toMatchObject({ exact: 3, ready: 0 });
    // Fatura exige o mês; conta e cartão juntos não.
    expect(
      (await api('POST', '/import/preview', { ...body, invoiceMonth: undefined })).statusCode,
    ).toBe(400);
    expect((await api('POST', '/import/preview', { ...body, accountId })).statusCode).toBe(400);
  });

  it('brings older items too, moving the account start without changing today', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Começou em outubro',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();
    const balance = async () => (await api('GET', `/accounts/${acc.id}`)).json().balance as number;
    const before = await balance();
    const csv = [
      'Data;Descrição;Valor',
      '10/09/2026;SALARIO;3000,00',
      '20/09/2026;MERCADO;-500,00',
      '05/10/2026;PADARIA;-20,00',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: acc.id, format: 'csv', content: csv })
    ).json();
    expect(pre.rows.map((r: { beforeInitialDate: boolean }) => r.beforeInitialDate)).toEqual([
      true,
      true,
      false,
    ]);
    const res = (
      await api('POST', '/import/commit', { accountId: acc.id, items: pre.rows, extendStart: true })
    ).json();
    expect(res).toMatchObject({ created: 3, newInitialDate: '2026-09-10' });
    const after = (await api('GET', `/accounts/${acc.id}`)).json();
    // Saldo inicial em 10/09 = 1.000 − (3.000 − 500) = −1.500; hoje só muda pela padaria.
    expect(after).toMatchObject({ initialDate: '2026-09-10', initialBalance: -150000 });
    expect(await balance()).toBe(before - 2000);
  });

  it('does not bring back an imported transaction that was deleted', async () => {
    const txs = (await api('GET', '/transactions?limit=50&q=PADARIA')).json().items;
    expect((await api('DELETE', `/transactions/${txs[0].id}`)).statusCode).toBe(204);
    const counts = (await preview(OFX)).json().counts;
    expect(counts.exact).toBe(3);
  });

  it('validates category kind and manages rules', async () => {
    const bad = await api('POST', '/import/commit', {
      accountId,
      items: [
        {
          date: '2026-10-20',
          type: 'income',
          amount: 100,
          description: 'X',
          importKey: 'k1',
          categoryId: market,
        },
      ],
    });
    expect(bad.statusCode).toBe(400);

    const created = await api('POST', '/category-rules', {
      pattern: 'Padaria Pão',
      categoryId: market,
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().pattern).toBe('padaria pao');
    const list = (await api('GET', '/category-rules')).json().items;
    expect(list.map((r: { pattern: string }) => r.pattern)).toEqual(['mercado sol', 'padaria pao']);
    expect((await api('DELETE', `/category-rules/${created.json().id}`)).statusCode).toBe(204);
    expect((await api('DELETE', `/category-rules/${created.json().id}`)).statusCode).toBe(404);
  });

  it('tags invoice payment lines on account statements with the technical category (out of reports)', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Fatura',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();
    const csv = [
      'Data;Descrição;Valor',
      '05/10/2026;Pagamento de fatura;-488,72',
      '06/10/2026;PAG FAT CARTAO;-120,00',
      '07/10/2026;Farmácia Popular;-50,00',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: acc.id, format: 'csv', content: csv })
    ).json();
    expect(pre.counts.ready).toBe(3);
    expect(pre.rows.map((r: { invoicePayment: boolean }) => r.invoicePayment)).toEqual([
      true,
      true,
      false,
    ]);
    expect(pre.rows[0].categoryId).toBeTruthy();
    expect(pre.rows[0].categoryId).toBe(pre.rows[1].categoryId);

    const beforeReport = (await api('GET', '/reports/by-category?from=2026-10&to=2026-10')).json()
      .total as number;
    const commit = (
      await api('POST', '/import/commit', { accountId: acc.id, items: pre.rows })
    ).json();
    expect(commit.created).toBe(3);
    // O saldo da conta desconta tudo (inclusive o pagamento de fatura), mas o relatório só conta a farmácia.
    expect((await api('GET', `/accounts/${acc.id}`)).json().balance).toBe(
      100000 - 48872 - 12000 - 5000,
    );
    const afterReport = (await api('GET', '/reports/by-category?from=2026-10&to=2026-10')).json()
      .total as number;
    expect(afterReport - beforeReport).toBe(5000);
  });

  it('classifies own transfers, reserves and card installments using bankCode and selfIdentifiers (12.1)', async () => {
    const pagbank = (
      await api('POST', '/accounts', {
        name: 'PagBank',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-10-01',
        bankCode: '0290',
        accountHint: '59258209-2',
      })
    ).json();
    expect(pagbank).toMatchObject({ bankCode: '0290', accountHint: '59258209-2' });

    const savedIds = await app.inject({
      method: 'PUT',
      url: '/api/me/self-identifiers',
      headers: { cookie, origin: appUrl },
      payload: { names: ['Fulano Freitas Silva'], cpfFragments: ['111.222'] },
    });
    expect(savedIds.statusCode).toBe(200);
    const me = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie } })).json();
    expect(me.selfIdentifiers).toEqual({
      names: ['Fulano Freitas Silva'],
      cpfFragments: ['111.222'],
    });

    const csv = [
      'Data;Descrição;Valor',
      '03/10/2026;Transferência recebida pelo Pix - FULANO FREITAS SILVA - •••.111.222-•• - PAGSEGURO (0290) Conta: 59258209-2;100,00',
      '04/10/2026;Aplicação RDB;-250,00',
      '05/10/2026;Compra no débito - SUPERMERCADOS BH;-43,61',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId, format: 'csv', content: csv })
    ).json();
    expect(pre.rows[0].classification).toMatchObject({
      kind: 'own_transfer',
      targetAccountId: pagbank.id,
      bankCode: '0290',
    });
    expect(pre.rows[1].classification).toMatchObject({
      kind: 'reserve_move',
      reserveDirection: 'deposit',
    });
    expect(pre.rows[2].classification).toMatchObject({ kind: 'regular' });
  });

  it('imports Nubank -> Caixa as one transfer pair, reconciles Caixa statement without duplicates, and converts old entries (12.2)', async () => {
    const nubank = (
      await api('POST', '/accounts', {
        name: 'Nubank T',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
        bankCode: '0260',
      })
    ).json();
    const caixa = (
      await api('POST', '/accounts', {
        name: 'Caixa T',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-10-01',
        bankCode: '0104',
      })
    ).json();

    // 1) Extrato do Nubank: saída de R$ 483,63 para a própria conta Caixa.
    const nuCsv = [
      'Data;Descrição;Valor',
      '09/10/2026;Transferência enviada pelo Pix - FULANO FREITAS SILVA - •••.111.222-•• - CAIXA (0104);-483,63',
    ].join('\n');
    const nuPre = (
      await api('POST', '/import/preview', { accountId: nubank.id, format: 'csv', content: nuCsv })
    ).json();
    expect(nuPre.rows[0].classification).toMatchObject({
      kind: 'own_transfer',
      targetAccountId: caixa.id,
    });
    const nuCommit = (
      await api('POST', '/import/commit', {
        accountId: nubank.id,
        items: [{ ...nuPre.rows[0], transferAccountId: caixa.id }],
      })
    ).json();
    expect(nuCommit).toMatchObject({ created: 1, linked: 0, confirmed: 0 });
    expect((await api('GET', `/accounts/${nubank.id}`)).json().balance).toBe(100000 - 48363);
    expect((await api('GET', `/accounts/${caixa.id}`)).json().balance).toBe(48363);

    // 2) Extrato da Caixa: entrada do mesmo R$ 483,63 casa com a perna já criada (não duplica).
    const caixaCsv = [
      'Data;Descrição;Valor',
      '09/10/2026;PIX RECEBIDO FULANO FREITAS SILVA;483,63',
    ].join('\n');
    const caixaPre = (
      await api('POST', '/import/preview', {
        accountId: caixa.id,
        format: 'csv',
        content: caixaCsv,
      })
    ).json();
    expect(caixaPre.rows[0].match).toMatchObject({ kind: 'settled', amount: 48363 });
    const caixaCommit = (
      await api('POST', '/import/commit', {
        accountId: caixa.id,
        items: [{ ...caixaPre.rows[0], matchId: caixaPre.rows[0].match.id }],
      })
    ).json();
    expect(caixaCommit).toMatchObject({ created: 0, linked: 1, confirmed: 0 });

    // Saldo inalterado e zero receitas/despesas criadas.
    expect((await api('GET', `/accounts/${caixa.id}`)).json().balance).toBe(48363);
    const caixaTxs = (await api('GET', `/transactions?accountId=${caixa.id}`)).json().items;
    expect(caixaTxs).toHaveLength(1);
    expect(caixaTxs[0].type).toBe('transfer_in');

    // 3) Converter lançamento antigo (ex.: Pix importado como receita) em transferência.
    const oldIncome = (
      await api('POST', '/transactions', {
        type: 'income',
        amount: 10000,
        date: '2026-10-03',
        description: 'Pix antigo do PagBank',
        accountId: nubank.id,
      })
    ).json();
    const converted = await api('POST', `/transactions/${oldIncome.id}/convert-transfer`, {
      counterpartAccountId: caixa.id,
    });
    expect(converted.statusCode).toBe(200);
    expect(converted.json().items.map((t: { type: string }) => t.type)).toEqual([
      'transfer_in',
      'transfer_out',
    ]);
    // Saldo Nubank não muda (já tinha +10000); Caixa perde 10000.
    expect((await api('GET', `/accounts/${nubank.id}`)).json().balance).toBe(
      100000 - 48363 + 10000,
    );
    expect((await api('GET', `/accounts/${caixa.id}`)).json().balance).toBe(48363 - 10000);
  });

  it('links imported account invoice payment to the open card invoice and converts old expenses (12.3)', async () => {
    const mpAcc = (
      await api('POST', '/accounts', {
        name: 'Conta MP',
        type: 'checking',
        initialBalance: 50000,
        initialDate: '2026-10-01',
        bankCode: '0323',
      })
    ).json();
    const mpCard = (
      await api('POST', '/cards', {
        name: 'Mercado Pago',
        limitAmount: 280000,
        closingDay: 5,
        dueDay: 13,
        paymentAccountId: mpAcc.id,
      })
    ).json();
    // Compra que cai na fatura 2026-10 (fecha 05/10, vence 13/10) de R$ 43,46.
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 4346,
      date: '2026-10-02',
      description: 'Compra MP',
      cardId: mpCard.id,
    });

    const csv = ['Data;Descrição;Valor', '10/10/2026;Pagamento de fatura do cartão;-43,46'].join(
      '\n',
    );
    const pre = (
      await api('POST', '/import/preview', { accountId: mpAcc.id, format: 'csv', content: csv })
    ).json();
    expect(pre.rows[0].classification.invoiceCandidate).toMatchObject({
      cardId: mpCard.id,
      referenceMonth: '2026-10',
      remaining: 4346,
    });

    const beforeReport = (await api('GET', '/reports/by-category?from=2026-10&to=2026-10')).json()
      .total as number;
    const commit = (
      await api('POST', '/import/commit', {
        accountId: mpAcc.id,
        items: [
          {
            ...pre.rows[0],
            invoicePaymentTarget: { cardId: mpCard.id, referenceMonth: '2026-10' },
          },
        ],
      })
    ).json();
    expect(commit.created).toBe(1);

    const inv = (await api('GET', `/cards/${mpCard.id}/invoices/2026-10`)).json();
    expect(inv).toMatchObject({ status: 'paid', paid: 4346, remaining: 0 });
    expect((await api('GET', `/accounts/${mpAcc.id}`)).json().balance).toBe(50000 - 4346);
    // Nada adicionado ao relatório de gastos.
    const afterReport = (await api('GET', '/reports/by-category?from=2026-10&to=2026-10')).json()
      .total as number;
    expect(afterReport).toBe(beforeReport);

    // Reimportar o mesmo arquivo não cria pagamento em dobro.
    const preAgain = (
      await api('POST', '/import/preview', { accountId: mpAcc.id, format: 'csv', content: csv })
    ).json();
    expect(preAgain.rows[0].duplicate).toBe('exact');

    // Converter despesa antiga em pagamento de fatura (fatura 2026-11).
    await api('POST', '/transactions', {
      type: 'expense',
      amount: 8000,
      date: '2026-10-10',
      description: 'Compra Nov',
      cardId: mpCard.id,
    });
    const oldExp = (
      await api('POST', '/transactions', {
        type: 'expense',
        amount: 8000,
        date: '2026-10-15',
        description: 'Pagamento antigo',
        accountId: mpAcc.id,
      })
    ).json();
    const conv = await api('POST', `/transactions/${oldExp.id}/convert-invoice-payment`, {
      cardId: mpCard.id,
      referenceMonth: '2026-11',
    });
    expect(conv.statusCode).toBe(200);
    expect(conv.json()).toMatchObject({ invoiceMonth: '2026-11', invoiceCardId: mpCard.id });
    const novInv = (await api('GET', `/cards/${mpCard.id}/invoices/2026-11`)).json();
    expect(novInv.paid).toBe(8000);
  });

  it('creates installment plans from card invoice CSV, links next month without duplicates, and replans shifted plans (12.4)', async () => {
    const nu = (
      await api('POST', '/cards', {
        name: 'Nubank Parc',
        limitAmount: 500000,
        closingDay: 21,
        dueDay: 28,
        paymentAccountId: accountId,
      })
    ).json();

    // 1) Fatura de outubro com "Pg *Newyorkperfum Byne - Parcela 5/6": cria plano 5..6 ancorado em 2026-10.
    const octCsv = [
      'date,title,amount',
      '2026-09-21,Pg *Newyorkperfum Byne - Parcela 5/6,37.24',
    ].join('\n');
    const octPre = (
      await api('POST', '/import/preview', {
        cardId: nu.id,
        invoiceMonth: '2026-10',
        format: 'csv',
        content: octCsv,
        invert: true,
      })
    ).json();
    expect(octPre.rows[0].classification).toMatchObject({
      kind: 'card_installment',
      installment: { current: 5, total: 6, cleanDescription: 'Pg *Newyorkperfum Byne' },
      shiftedPlan: null,
    });

    const octCommit = (
      await api('POST', '/import/commit', {
        cardId: nu.id,
        invoiceMonth: '2026-10',
        items: [
          {
            ...octPre.rows[0],
            installmentPlan: {
              description: octPre.rows[0].classification.installment.cleanDescription,
              current: 5,
              total: 6,
            },
          },
        ],
      })
    ).json();
    expect(octCommit).toMatchObject({ created: 1, linked: 0 });

    // A parcela 6/6 já aparece automaticamente na fatura de novembro!
    const novInv = (await api('GET', `/cards/${nu.id}/invoices/2026-11`)).json();
    expect(novInv.total).toBe(3724);
    expect(novInv.entries[0].description).toBe('Pg *Newyorkperfum Byne (6/6)');

    // Reimportar o mesmo CSV de outubro não duplica.
    const octAgain = (
      await api('POST', '/import/preview', {
        cardId: nu.id,
        invoiceMonth: '2026-10',
        format: 'csv',
        content: octCsv,
        invert: true,
      })
    ).json();
    expect(octAgain.rows[0].duplicate).toBe('exact');

    // Importar o CSV de novembro com "Parcela 6/6" casa com a 6/6 criada pelo plano (sem duplicar).
    const novCsv = [
      'date,title,amount',
      '2026-10-21,Pg *Newyorkperfum Byne - Parcela 6/6,37.24',
    ].join('\n');
    const novPre = (
      await api('POST', '/import/preview', {
        cardId: nu.id,
        invoiceMonth: '2026-11',
        format: 'csv',
        content: novCsv,
        invert: true,
      })
    ).json();
    expect(novPre.rows[0].match).toMatchObject({ kind: 'planned', amount: 3724 });

    // 2) Plano deslocado (parcela 2 cadastrada em nov/2026, mas a fatura real de out/2026 traz Parcela 2/4).
    const shifted = (
      await api('POST', '/installment-plans', {
        description: 'Parafusadeira',
        cardId: nu.id,
        installmentAmount: 1349,
        installments: 4,
        startInstallment: 2,
        anchorInvoiceMonth: '2026-11',
      })
    ).json();
    const fixCsv = ['date,title,amount', '2026-09-25,Parafusadeira - Parcela 2/4,13.49'].join('\n');
    const fixPre = (
      await api('POST', '/import/preview', {
        cardId: nu.id,
        invoiceMonth: '2026-10',
        format: 'csv',
        content: fixCsv,
        invert: true,
      })
    ).json();
    expect(fixPre.rows[0].classification.shiftedPlan).toMatchObject({
      planId: shifted.id,
      fromMonth: '2026-11',
      number: 2,
    });
    const fixCommit = (
      await api('POST', '/import/commit', {
        cardId: nu.id,
        invoiceMonth: '2026-10',
        items: [
          {
            ...fixPre.rows[0],
            replanPlan: { planId: shifted.id, number: 2 },
          },
        ],
      })
    ).json();
    expect(fixCommit).toMatchObject({ created: 0, linked: 1 });
    const fixedPlan = (await api('GET', `/installment-plans/${shifted.id}`)).json();
    expect(
      fixedPlan.entries.map((e: { installmentNumber: number; invoiceMonth: string }) => [
        e.installmentNumber,
        e.invoiceMonth,
      ]),
    ).toEqual([
      [2, '2026-10'],
      [3, '2026-11'],
      [4, '2026-12'],
    ]);
  });

  it('checks OFX LEDGERBAL against app balance, explains gap with unconfirmed planned entry, and marks reconciled (12.5)', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Saldo',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();

    // Previsto ainda não confirmado que não está no extrato (ex.: débito em outro dia).
    const planned = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'planned',
        amount: 25000,
        date: '2026-10-08',
        description: 'Juros de obra',
        accountId: acc.id,
      })
    ).json();

    // Extrato OFX com uma compra de -100,00 e LEDGERBAL de 650,00 (= 1000 - 100 - 250).
    const ofx = `<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>
<STMTTRN><DTPOSTED>20261005<TRNAMT>-100.00<FITID>bal-1<MEMO>Supermercado</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>650.00<DTASOF>20261010</LEDGERBAL>
</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`;

    const pre = (
      await api('POST', '/import/preview', { accountId: acc.id, format: 'ofx', content: ofx })
    ).json();
    expect(pre.balanceCheck).toMatchObject({
      bankBalance: 65000,
      date: '2026-10-10',
      source: 'ofx',
      appBalance: 100000,
      projectedAppBalance: 90000,
      gap: -25000,
    });
    expect(pre.balanceCheck.explanations[0].items[0]).toMatchObject({
      id: planned.id,
      kind: 'planned',
      effect: -25000,
    });

    // Importa o OFX: diferença continua -250,00 (não reconciliado ainda).
    const committed = (
      await api('POST', '/import/commit', {
        accountId: acc.id,
        items: [pre.rows[0]],
        statementBalance: { amount: 65000, date: '2026-10-10' },
      })
    ).json();
    expect(committed.balanceCheck).toMatchObject({
      gap: -25000,
      reconciled: false,
    });

    // Confirma o previsto e roda conferência manual: gap = 0 e grava lastReconciledAt!
    await api('POST', `/transactions/${planned.id}/settle`, { date: '2026-10-08' });
    const check = (
      await api('POST', '/import/balance-check', {
        accountId: acc.id,
        bankBalance: 65000,
        date: '2026-10-10',
      })
    ).json();
    expect(check).toMatchObject({ gap: 0, reconciled: true });

    const accAfter = (await api('GET', `/accounts/${acc.id}`)).json();
    expect(accAfter).toMatchObject({
      lastReconciledAt: '2026-10-10',
      lastReconciledBalance: 65000,
    });
  });

  it('suggests category from history via pg_trgm and flags suggestRule after 3 occurrences (12.7)', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Histórico',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-09-01',
      })
    ).json();
    const transportCat = (
      await api('POST', '/categories', { name: 'Transporte Hist', kind: 'expense' })
    ).json();

    // 3 lançamentos parecidos já categorizados em Transporte Hist.
    for (const [d, desc] of [
      ['2026-09-10', 'Dl*Uberrides *Trip 101'],
      ['2026-09-15', 'Dl*Uberrides *Trip 202'],
      ['2026-09-20', 'Dl*Uberrides *Trip 303'],
    ] as const) {
      await api('POST', '/transactions', {
        type: 'expense',
        amount: 2500,
        date: d,
        description: desc,
        accountId: acc.id,
        categoryId: transportCat.id,
      });
    }

    const csv = [
      'Data;Descrição;Valor',
      '05/10/2026;Dl*Uberrides *Trip 404;-34,90',
      '06/10/2026;Estabelecimento Totalmente Novo;-50,00',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: acc.id, format: 'csv', content: csv })
    ).json();

    expect(pre.rows[0].categoryId).toBe(transportCat.id);
    expect(pre.rows[0].historySuggestion).toMatchObject({
      categoryId: transportCat.id,
      categoryName: 'Transporte Hist',
      matchCount: 3,
      suggestRule: true,
    });
    expect(pre.rows[0].historySuggestion.similarity).toBeGreaterThanOrEqual(0.5);
    expect(pre.rows[1].categoryId).toBeNull();
    expect(pre.rows[1].historySuggestion).toBeNull();
  });

  it('reconciles a debt installment planned on Nubank when debited in Caixa statement and settles on Caixa', async () => {
    const nubank = (
      await api('POST', '/accounts', {
        name: 'Nubank Cross',
        type: 'checking',
        initialBalance: 200000,
        initialDate: '2026-10-01',
      })
    ).json();
    const caixa = (
      await api('POST', '/accounts', {
        name: 'Caixa Cross',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();
    const debtRes = await api('POST', '/debts', {
      name: 'Apto Cross',
      direction: 'i_owe',
      kind: 'property',
      completionDate: '2026-12-31',
      paymentAccountId: nubank.id,
      phases: [
        {
          name: 'Juros de obra',
          system: 'variable',
          firstDueDate: '2026-10-10',
          endsAtCompletion: true,
          values: [{ month: '2026-10', amount: 48363 }],
        },
      ],
    });
    expect(debtRes.statusCode).toBe(201);
    const debt = debtRes.json();
    const instId = debt.installments[0].id as string;

    const csv = ['Data;Descrição;Valor', '10/10/2026;DEBITO PRESTACAO HAB;-525,55'].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: caixa.id, format: 'csv', content: csv })
    ).json();
    expect(pre.rows[0].match).toMatchObject({
      kind: 'planned',
      accountName: 'Nubank Cross',
      amount: 48363,
    });

    const row = pre.rows[0];
    const commitRes = (
      await api('POST', '/import/commit', {
        accountId: caixa.id,
        items: [
          {
            date: row.date,
            type: row.type,
            amount: row.amount,
            description: row.description,
            importKey: row.importKey,
            categoryId: null,
            saveRule: false,
            matchId: row.match.id,
          },
        ],
      })
    ).json();
    expect(commitRes.confirmed).toBe(1);

    // Saldo descontado na Caixa (não no Nubank) e parcela marcada como paga!
    expect((await api('GET', `/accounts/${caixa.id}`)).json().balance).toBe(100000 - 52555);
    expect((await api('GET', `/accounts/${nubank.id}`)).json().balance).toBe(200000);
    const debtAfter = (await api('GET', `/debts/${debt.id}`)).json();
    const instAfter = debtAfter.installments.find((i: { id: string }) => i.id === instId);
    expect(instAfter.status).toBe('paid');
    expect(instAfter.paidAmount).toBe(52555);
  });

  it('links a reimbursement to an expense imported in the same statement via reimbursesImportKey', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Reembolso',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();

    const commitRes = await api('POST', '/import/commit', {
      accountId: acc.id,
      items: [
        {
          date: '2026-10-10',
          type: 'income',
          amount: 900,
          description: 'Reembolso Loja Teste',
          importKey: 'fit:reimb-1',
          specialAction: {
            kind: 'reimbursement',
            reimbursesImportKey: 'fit:exp-1',
          },
        },
        {
          date: '2026-10-10',
          type: 'expense',
          amount: 900,
          description: 'Compra Loja Teste',
          importKey: 'fit:exp-1',
        },
      ],
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().created).toBe(2);

    const list = (await api('GET', `/transactions?accountId=${acc.id}`)).json().items as {
      id: string;
      description: string;
      type: string;
      reimbursesTransactionId: string | null;
    }[];
    const exp = list.find((t) => t.description === 'Compra Loja Teste');
    const reimb = list.find((t) => t.description === 'Reembolso Loja Teste');
    expect(exp).toBeTruthy();
    expect(reimb?.reimbursesTransactionId).toBe(exp?.id);

    // Rejeita se a despesa referenciada não estiver selecionada no lote.
    const badRes = await api('POST', '/import/commit', {
      accountId: acc.id,
      items: [
        {
          date: '2026-10-09',
          type: 'income',
          amount: 500,
          description: 'Reembolso Órfão',
          importKey: 'fit:reimb-orphan',
          specialAction: {
            kind: 'reimbursement',
            reimbursesImportKey: 'fit:missing',
          },
        },
      ],
    });
    expect(badRes.statusCode).toBe(400);
  });

  it('extends newly created pocket start date while keeping initialBalance 0, and preserves balance for existing accounts', async () => {
    const mp = (
      await api('POST', '/accounts', {
        name: 'MP Origem',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-09-01',
      })
    ).json();
    const pocket = (
      await api('POST', '/accounts', {
        name: 'Caixinha Nova',
        type: 'savings',
        parentAccountId: mp.id,
        initialBalance: 0,
        initialDate: '2026-10-15',
      })
    ).json();

    // Sem extendCounterpartStart, rejeita data anterior ao início da caixinha.
    const rejected = await api('POST', '/import/commit', {
      accountId: mp.id,
      items: [
        {
          date: '2026-10-05',
          type: 'expense',
          amount: 20000,
          description: 'Reserva Caixinha',
          importKey: 'fit:pocket-1',
          transferAccountId: pocket.id,
        },
      ],
    });
    expect(rejected.statusCode).toBe(400);

    // Com extendCounterpartStart: recua início da caixinha vazia, mantém initialBalance 0 e soma R$ 200,00.
    const accepted = await api('POST', '/import/commit', {
      accountId: mp.id,
      extendCounterpartStart: true,
      items: [
        {
          date: '2026-10-05',
          type: 'expense',
          amount: 20000,
          description: 'Reserva Caixinha',
          importKey: 'fit:pocket-1',
          transferAccountId: pocket.id,
        },
      ],
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json().created).toBe(1);

    const pocketAfter = (await api('GET', `/accounts/${pocket.id}`)).json();
    expect(pocketAfter.initialDate).toBe('2026-10-05');
    expect(pocketAfter.initialBalance).toBe(0);
    expect(pocketAfter.balance).toBe(20000);

    // Conta já com saldo inicial (500,00): recua data e ajusta initialBalance para preservar o saldo atual (500,00).
    const existing = (
      await api('POST', '/accounts', {
        name: 'Conta Existente',
        type: 'checking',
        initialBalance: 50000,
        initialDate: '2026-10-12',
      })
    ).json();
    const existingCommit = await api('POST', '/import/commit', {
      accountId: mp.id,
      extendCounterpartStart: true,
      items: [
        {
          date: '2026-10-08',
          type: 'expense',
          amount: 20000,
          description: 'Pix Conta Existente',
          importKey: 'fit:existing-1',
          transferAccountId: existing.id,
        },
      ],
    });
    expect(existingCommit.statusCode).toBe(200);

    const existingAfter = (await api('GET', `/accounts/${existing.id}`)).json();
    expect(existingAfter.initialDate).toBe('2026-10-08');
    expect(existingAfter.initialBalance).toBe(30000);
    expect(existingAfter.balance).toBe(50000);

    // Reimportação idempotente não altera initialBalance novamente.
    await api('POST', '/import/commit', {
      accountId: mp.id,
      extendCounterpartStart: true,
      items: [
        {
          date: '2026-10-08',
          type: 'expense',
          amount: 20000,
          description: 'Pix Conta Existente',
          importKey: 'fit:existing-1',
          transferAccountId: existing.id,
        },
      ],
    });
    const existingReplay = (await api('GET', `/accounts/${existing.id}`)).json();
    expect(existingReplay.initialBalance).toBe(30000);
    expect(existingReplay.balance).toBe(50000);
  });

  it('auto-matches counterpart account for own_transfer without bank code when exact amount exists in ±3 days', async () => {
    const nu = (
      await api('POST', '/accounts', {
        name: 'Nubank Auto',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-10-01',
      })
    ).json();
    const caixa = (
      await api('POST', '/accounts', {
        name: 'Caixa Auto',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-10-01',
      })
    ).json();
    // Atualiza identificadores do titular para casar o nome completo.
    await app.inject({
      method: 'PATCH',
      url: '/api/me/settings',
      headers: { cookie, origin: appUrl },
      payload: { selfIdentifiers: { names: ['Fulano Freitas Silva'], cpfFragments: ['111.222'] } },
    });

    await api('POST', '/transactions', {
      type: 'expense',
      amount: 52600,
      date: '2026-10-07',
      description: 'Pix enviado conta externa',
      accountId: nu.id,
    });

    const csv = [
      'Data;Descrição;Valor',
      '08/10/2026;Pix recebido - Fulano Freitas Silva;526,00',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: caixa.id, format: 'csv', content: csv })
    ).json();

    expect(pre.rows[0].classification.kind).toBe('own_transfer');
    expect(pre.rows[0].classification.targetAccountId).toBe(nu.id);
    expect(pre.rows[0].classification.reason).toContain('Nubank Auto');
  });

  it('does not falsely match history suggestions on generic Pix prefixes', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Pix Limpo',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-09-01',
      })
    ).json();
    const foodCat = (
      await api('POST', '/categories', { name: 'Lanche Teste', kind: 'expense' })
    ).json();

    await api('POST', '/transactions', {
      type: 'expense',
      amount: 1500,
      date: '2026-09-10',
      description: 'Transferência enviada pelo Pix - PADARIA CENTRAL - 11.222.333/0001-44',
      accountId: acc.id,
      categoryId: foodCat.id,
    });

    const csv = [
      'Data;Descrição;Valor',
      '05/10/2026;Transferência enviada pelo Pix - FARMACIA POPULAR - 99.888.777/0001-66;-45,00',
    ].join('\n');
    const pre = (
      await api('POST', '/import/preview', { accountId: acc.id, format: 'csv', content: csv })
    ).json();
    expect(pre.rows[0].categoryId).toBeNull();
    expect(pre.rows[0].historySuggestion).toBeNull();

    // Tentar criar manualmente uma regra genérica deve falhar com 400.
    const badRule = await api('POST', '/category-rules', {
      pattern: 'transferencia enviada pelo',
      categoryId: foodCat.id,
    });
    expect(badRule.statusCode).toBe(400);
  });

  it('rejects loanItems referencing a contactId from another space', async () => {
    const fakeContactId = '01900000-0000-7000-8000-000000000099';
    const res = await api('POST', '/import/commit', {
      accountId,
      items: [
        {
          importKey: 'fit:cross-contact-1',
          date: '2026-10-10',
          type: 'expense',
          amount: 20000,
          description: 'Empréstimo teste',
          specialAction: { kind: 'loan_given', contactId: fakeContactId },
        },
      ],
    });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
  });

  it('keeps extendStart idempotent on retry and handles soft-deleted importKey conflicts on matchId', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Idempotente',
        type: 'checking',
        initialBalance: 50000,
        initialDate: '2026-10-01',
      })
    ).json();

    const item = {
      importKey: 'fit:early-idem-1',
      date: '2026-09-20',
      type: 'expense' as const,
      amount: 12000,
      description: 'Compra antiga',
    };

    const first = await api('POST', '/import/commit', {
      accountId: acc.id,
      extendStart: true,
      items: [item],
    });
    expect(first.statusCode).toBe(200);
    const afterFirst = (await api('GET', '/accounts'))
      .json()
      .items.find((a: { id: string }) => a.id === acc.id);
    expect(afterFirst.initialDate).toBe('2026-09-20');
    expect(afterFirst.initialBalance).toBe(62000);
    expect(afterFirst.balance).toBe(50000);

    // Reenvio idêntico não pode alterar initialBalance de novo.
    const second = await api('POST', '/import/commit', {
      accountId: acc.id,
      extendStart: true,
      items: [item],
    });
    expect(second.statusCode).toBe(200);
    const afterSecond = (await api('GET', '/accounts'))
      .json()
      .items.find((a: { id: string }) => a.id === acc.id);
    expect(afterSecond.initialBalance).toBe(62000);
    expect(afterSecond.balance).toBe(50000);

    // Excluir o lançamento mantém o importKey ocupado; confirmar um previsto com a mesma chave não dá 500.
    const createdTx = (
      await api('GET', `/transactions?accountId=${acc.id}&q=${encodeURIComponent('Compra antiga')}`)
    ).json().items[0];
    expect((await api('DELETE', `/transactions/${createdTx.id}`)).statusCode).toBe(204);

    const planned = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'planned',
        amount: 12000,
        date: '2026-10-05',
        description: 'Previsto conflito',
        accountId: acc.id,
      })
    ).json();
    const matchRes = await api('POST', '/import/commit', {
      accountId: acc.id,
      items: [
        {
          importKey: 'fit:early-idem-1',
          date: '2026-10-05',
          type: 'expense',
          amount: 12000,
          description: 'Previsto conflito',
          matchId: planned.id,
        },
      ],
    });
    expect(matchRes.statusCode).toBe(200);
    expect(matchRes.json().confirmed).toBe(1);
  });

  it('saveRule updates an existing rule pointing to an archived category', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Regra',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-10-01',
      })
    ).json();
    const oldCat = (
      await api('POST', '/categories', { name: 'Antiga Arq', kind: 'expense' })
    ).json();
    const newCat = (
      await api('POST', '/categories', { name: 'Nova Ativa', kind: 'expense' })
    ).json();

    expect(
      (
        await api('POST', '/category-rules', {
          pattern: 'padaria estrela',
          categoryId: oldCat.id,
        })
      ).statusCode,
    ).toBe(201);
    expect((await api('PATCH', `/categories/${oldCat.id}`, { archived: true })).statusCode).toBe(
      200,
    );

    const commitRes = await api('POST', '/import/commit', {
      accountId: acc.id,
      items: [
        {
          importKey: 'fit:rule-reactivate-1',
          date: '2026-10-06',
          type: 'expense',
          amount: 1500,
          description: 'Padaria Estrela',
          categoryId: newCat.id,
          saveRule: true,
        },
      ],
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().rulesCreated).toBe(1);

    const rules = (await api('GET', '/category-rules')).json().items as {
      pattern: string;
      categoryId: string;
    }[];
    expect(rules.find((r) => r.pattern === 'padaria estrela')?.categoryId).toBe(newCat.id);
  });

  it('commits card purchases, card installments as third_party, and card credits as reimbursement', async () => {
    const card = (
      await api('POST', '/cards', {
        name: 'Cartão Especiais',
        limitAmount: 500_000,
        closingDay: 5,
        dueDay: 12,
      })
    ).json();
    const commitRes = await api('POST', '/import/commit', {
      cardId: card.id,
      invoiceMonth: '2026-10',
      items: [
        {
          importKey: 'card:tp-single-1',
          date: '2026-09-20',
          type: 'expense',
          amount: 15_000,
          description: 'Compra amigo avulsa',
          specialAction: { kind: 'third_party' },
        },
        {
          importKey: 'card:tp-inst-1',
          date: '2026-09-21',
          type: 'expense',
          amount: 10_000,
          description: 'Celular amigo 2/3',
          specialAction: { kind: 'third_party' },
          installmentPlan: { description: 'Celular amigo', current: 2, total: 3 },
        },
        {
          importKey: 'card:reimb-1',
          date: '2026-09-22',
          type: 'income',
          amount: 5_000,
          description: 'Reembolso loja',
          specialAction: { kind: 'reimbursement' },
        },
      ],
    });
    expect(commitRes.statusCode).toBe(200);
    expect(commitRes.json().created).toBe(3);

    const cats = (await api('GET', '/categories?includeSystem=true')).json().items as {
      id: string;
      systemKey: string | null;
    }[];
    const tpCatId = cats.find((c) => c.systemKey === 'third_party')?.id;
    const reimbCatId = cats.find((c) => c.systemKey === 'reimbursement')?.id;
    expect(tpCatId).toBeTruthy();
    expect(reimbCatId).toBeTruthy();

    const inv = (await api('GET', `/cards/${card.id}/invoices/2026-10`)).json();
    expect(inv.thirdPartyAmount).toBe(25_000);
    const items = inv.entries as { description: string; categoryId: string | null }[];
    expect(items.find((i) => i.description === 'Compra amigo avulsa')?.categoryId).toBe(tpCatId);
    expect(items.find((i) => i.description.startsWith('Celular amigo'))?.categoryId).toBe(tpCatId);
    expect(items.find((i) => i.description === 'Reembolso loja')?.categoryId).toBe(reimbCatId);
  });

  it('allows repeated FITID across different card invoices and reconciles rounded auto-settled installments', async () => {
    const card = (
      await api('POST', '/cards', {
        name: 'Cartão FITID',
        limitAmount: 500_000,
        closingDay: 21,
        dueDay: 28,
      })
    ).json();

    // Fatura de dezembro/2026: compra avulsa (-52,68) + Havan 1/5 (-18,02) com FITIDs reais.
    const decCommit = await api('POST', '/import/commit', {
      cardId: card.id,
      invoiceMonth: '2026-12',
      items: [
        {
          importKey: 'fit:shared-refund-fitid',
          date: '2026-12-13',
          type: 'expense',
          amount: 5_268,
          description: 'Shopee *Streetacessori',
        },
        {
          importKey: 'fit:havan-fitid',
          date: '2026-12-20',
          type: 'expense',
          amount: 1_802,
          description: 'Havan - Parcela 1/5',
          installmentPlan: { description: 'Havan', current: 1, total: 5 },
        },
      ],
    });
    expect(decCommit.statusCode).toBe(200);

    // Preview da fatura de janeiro/2027 com MESMOS FITIDs: estorno (+21,73) e Havan 2/5 (-17,98).
    const janOfx = `OFXHEADER:100
DATA:OFXSGML
<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><BANKTRANLIST>
<STMTTRN><TRNTYPE>CREDIT<DTPOSTED>20261229000000[-3:BRT]<TRNAMT>21.73<FITID>shared-refund-fitid<MEMO>Crédito Shopee</STMTTRN>
<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261221000000[-3:BRT]<TRNAMT>-17.98<FITID>havan-fitid<MEMO>Havan - Parcela 2/5</STMTTRN>
</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>`;
    const pre = (
      await api('POST', '/import/preview', {
        cardId: card.id,
        invoiceMonth: '2027-01',
        format: 'ofx',
        content: janOfx,
      })
    ).json();
    expect(pre.rows).toHaveLength(2);
    const refundRow = pre.rows.find((r: { amount: number }) => r.amount === 2_173);
    const havanRow = pre.rows.find((r: { amount: number }) => r.amount === 1_798);
    expect(refundRow.duplicate).toBeNull();
    expect(havanRow.duplicate).toBeNull();
    expect(havanRow.match?.id).toBeTruthy();

    const janCommit = await api('POST', '/import/commit', {
      cardId: card.id,
      invoiceMonth: '2027-01',
      items: [
        {
          importKey: refundRow.importKey,
          date: refundRow.date,
          type: refundRow.type,
          amount: refundRow.amount,
          description: refundRow.description,
        },
        {
          importKey: havanRow.importKey,
          date: havanRow.date,
          type: havanRow.type,
          amount: havanRow.amount,
          description: havanRow.description,
          matchId: havanRow.match.id,
        },
      ],
    });
    expect(janCommit.statusCode).toBe(200);

    const janInv = (await api('GET', `/cards/${card.id}/invoices/2027-01`)).json();
    expect(janInv.total).toBe(1_798 - 2_173);
  });
});
