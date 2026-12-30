import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../app';
import { createAuth } from '../../auth/auth';
import { createAdminInvite } from '../../cli/create-invite';
import { createTempDb, testDatabaseUrl } from '../../test/temp-db';

const appUrl = 'http://localhost:5174';

describe.skipIf(!testDatabaseUrl)('special financial movements (15.3)', () => {
  let drop: () => Promise<void>;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let spaceId: string;

  const api = (method: 'GET' | 'POST' | 'PATCH', path: string, payload?: unknown) =>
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
    app = buildApp({ db: temp.db, auth, appUrl, today: () => '2026-12-20' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/sign-up/email',
      headers: { origin: appUrl },
      payload: {
        name: 'Samuel',
        email: 'special-mov@ex.com',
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

  it('handles own transfer, third-party transit, loans and net reimbursement accurately', async () => {
    const nubank = (
      await api('POST', '/accounts', {
        name: 'Nubank',
        type: 'checking',
        initialBalance: 100000, // R$ 1.000
        initialDate: '2026-12-01',
      })
    ).json();
    const itau = (
      await api('POST', '/accounts', {
        name: 'Itaú',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-12-01',
      })
    ).json();

    const cats = (await api('GET', '/categories')).json().items as {
      id: string;
      name: string;
      kind: string;
      isSystem: boolean;
    }[];
    const comprasCat = cats.find((c) => c.name === 'Compras' && !c.isSystem);
    expect(comprasCat).toBeDefined();
    if (!comprasCat) return;

    // Exemplo 1: Transferência própria de R$ 500 (Nubank -> Itaú)
    const tr = await api('POST', '/transfers', {
      fromAccountId: nubank.id,
      toAccountId: itau.id,
      amount: 50000,
      date: '2026-12-05',
      description: 'Transferência Nubank -> Itaú',
    });
    expect(tr.statusCode).toBe(201);

    let monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    expect(monthly.totals.expense).toBe(0);

    // Exemplo 2: Dinheiro de terceiro (recebe R$ 300 para pagar conta dele)
    const thirdIn = await api('POST', '/transactions', {
      type: 'income',
      status: 'settled',
      amount: 30000,
      date: '2026-12-06',
      description: 'Dinheiro do Carlos para conta de luz',
      accountId: nubank.id,
      specialKind: 'third_party',
    });
    expect(thirdIn.statusCode).toBe(201);

    // Antes do pagamento: não é renda, e o patrimônio é neutralizado pelo passivo de terceiros.
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    let nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);
    expect(nw.liabilityLines).toEqual(
      expect.arrayContaining([{ label: 'Valores de terceiros em trânsito', amount: 30000 }]),
    );

    // Paga a conta de R$ 300 vinculada ao recebimento.
    const thirdOut = await api('POST', '/transactions', {
      type: 'expense',
      status: 'settled',
      amount: 30000,
      date: '2026-12-07',
      description: 'Conta de luz do Carlos',
      accountId: nubank.id,
      specialKind: 'third_party',
      linkedTransactionId: thirdIn.json().id,
    });
    expect(thirdOut.statusCode).toBe(201);
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    expect(monthly.totals.expense).toBe(0);
    nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);
    expect(
      nw.liabilityLines.find((l: { label: string }) => l.label.includes('terceiros')),
    ).toBeUndefined();

    // Exemplo 3: Empréstimo concedido R$ 500 + devolução R$ 500
    const loanGiven = (
      await api('POST', '/debts', {
        name: 'Empréstimo João',
        direction: 'owed_to_me',
        kind: 'personal_loan',
        principal: 50000,
        moneyAccountId: nubank.id,
        moneyDate: '2026-12-08',
        phases: [
          {
            name: 'Única',
            system: 'fixed',
            total: 50000,
            index: 'none',
            installments: 1,
            firstDueDate: '2026-12-25',
          },
        ],
      })
    ).json();
    expect(loanGiven.summary.outstandingPrincipal).toBe(50000);
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.expense).toBe(0);
    nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);

    // Devolução do empréstimo concedido
    const payGiven = await api('POST', `/debts/${loanGiven.id}/installments/1/pay`, {
      accountId: nubank.id,
      amount: 50000,
      date: '2026-12-10',
    });
    expect(payGiven.statusCode).toBe(200);
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);

    // Exemplo 4: Empréstimo recebido R$ 1.000 + quitação R$ 1.000
    const loanRecv = (
      await api('POST', '/debts', {
        name: 'Empréstimo Maria',
        direction: 'i_owe',
        kind: 'personal_loan',
        principal: 100000,
        moneyAccountId: nubank.id,
        moneyDate: '2026-12-11',
        phases: [
          {
            name: 'Única',
            system: 'fixed',
            total: 100000,
            index: 'none',
            installments: 1,
            firstDueDate: '2026-12-28',
          },
        ],
      })
    ).json();
    expect(loanRecv.summary.outstandingPrincipal).toBe(100000);
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);

    const payRecv = await api('POST', `/debts/${loanRecv.id}/installments/1/pay`, {
      accountId: nubank.id,
      amount: 100000,
      date: '2026-12-12',
    });
    expect(payRecv.statusCode).toBe(200);
    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.expense).toBe(0);
    nw = (await api('GET', '/reports/net-worth')).json();
    expect(nw.net).toBe(100000);

    // Exemplo 5: Compra R$ 200 + reembolso parcial R$ 80 => R$ 120 líquido em Compras, R$ 0 receita
    const purchase = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'settled',
        amount: 20000,
        date: '2026-12-14',
        description: 'Compra Loja Y',
        accountId: nubank.id,
        categoryId: comprasCat.id,
      })
    ).json();
    const reimb = await api('POST', '/transactions', {
      type: 'income',
      status: 'settled',
      amount: 8000,
      date: '2026-12-15',
      description: 'Reembolso parcial Loja Y',
      accountId: nubank.id,
      reimbursesTransactionId: purchase.id,
    });
    expect(reimb.statusCode).toBe(201);

    monthly = (await api('GET', '/reports/monthly?months=1')).json();
    expect(monthly.totals.income).toBe(0);
    expect(monthly.totals.expense).toBe(12000);

    const byCat = (
      await api('GET', '/reports/by-category?kind=expense&from=2026-12&to=2026-12')
    ).json();
    expect(byCat.total).toBe(12000);
    expect(byCat.items[0].name).toBe('Compras');
    expect(byCat.items[0].amount).toBe(12000);
  });

  it('supports bulk mark_third_party and mark_reimbursement actions, skipping transfers', async () => {
    const acc1 = (
      await api('POST', '/accounts', {
        name: 'Conta Lote 1',
        type: 'checking',
        initialBalance: 100000,
        initialDate: '2026-12-01',
      })
    ).json();
    const acc2 = (
      await api('POST', '/accounts', {
        name: 'Conta Lote 2',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-12-01',
      })
    ).json();

    const exp = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'settled',
        amount: 5000,
        date: '2026-12-10',
        description: 'Compra para amigo',
        accountId: acc1.id,
      })
    ).json();
    const inc1 = (
      await api('POST', '/transactions', {
        type: 'income',
        status: 'settled',
        amount: 5000,
        date: '2026-12-11',
        description: 'Pix amigo devolvendo',
        accountId: acc1.id,
      })
    ).json();
    const inc2 = (
      await api('POST', '/transactions', {
        type: 'income',
        status: 'settled',
        amount: 3000,
        date: '2026-12-12',
        description: 'Reembolso loja',
        accountId: acc1.id,
      })
    ).json();
    const trf = (
      await api('POST', '/transfers', {
        fromAccountId: acc1.id,
        toAccountId: acc2.id,
        amount: 1000,
        date: '2026-12-12',
        description: 'Transferência própria',
      })
    ).json();
    const trfLegId = trf.items[0].id as string;

    // mark_third_party marca despesa + receita e ignora transferência.
    const thirdRes = (
      await api('POST', '/transactions/batch', {
        action: 'mark_third_party',
        ids: [exp.id, inc1.id, trfLegId],
      })
    ).json();
    expect(thirdRes.affected).toBe(2);

    const cats = (await api('GET', '/categories?includeSystem=true')).json().items as {
      id: string;
      systemKey: string | null;
    }[];
    const thirdPartyCatId = cats.find((c) => c.systemKey === 'third_party')?.id;
    const reimbCatId = cats.find((c) => c.systemKey === 'reimbursement')?.id;
    expect((await api('GET', `/transactions/${exp.id}`)).json().categoryId).toBe(thirdPartyCatId);
    expect((await api('GET', `/transactions/${inc1.id}`)).json().categoryId).toBe(thirdPartyCatId);

    // mark_reimbursement marca apenas receitas e ignora despesas/transferências.
    const reimbRes = (
      await api('POST', '/transactions/batch', {
        action: 'mark_reimbursement',
        ids: [inc2.id, exp.id, trfLegId],
      })
    ).json();
    expect(reimbRes.affected).toBe(1);
    expect((await api('GET', `/transactions/${inc2.id}`)).json().categoryId).toBe(reimbCatId);
    expect((await api('GET', `/transactions/${exp.id}`)).json().categoryId).toBe(thirdPartyCatId);
  });

  it('validates linked/reimbursed ids across spaces and supports specialKind on card items', async () => {
    const otherSpace = (
      await app.inject({
        method: 'POST',
        url: '/api/spaces',
        headers: { cookie, origin: appUrl },
        payload: { name: 'Espaço Isolado' },
      })
    ).json().id as string;
    expect(otherSpace).toBeTruthy();
    const otherAcc = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${otherSpace}/accounts`,
        headers: { cookie, origin: appUrl },
        payload: {
          name: 'Conta Outro',
          type: 'checking',
          initialBalance: 0,
          initialDate: '2026-12-01',
        },
      })
    ).json();
    const otherExp = (
      await app.inject({
        method: 'POST',
        url: `/api/spaces/${otherSpace}/transactions`,
        headers: { cookie, origin: appUrl },
        payload: {
          type: 'expense',
          status: 'settled',
          amount: 4000,
          date: '2026-12-05',
          description: 'Despesa alheia',
          accountId: otherAcc.id,
        },
      })
    ).json();

    const card = (
      await api('POST', '/cards', {
        name: 'Cartão Especial',
        brand: 'visa',
        limitAmount: 100000,
        closingDay: 20,
        dueDay: 28,
      })
    ).json();
    const cardRefund = (
      await api('POST', '/transactions', {
        type: 'income',
        amount: 4000,
        date: '2026-12-10',
        description: 'Estorno cartão',
        cardId: card.id,
      })
    ).json();

    // Reembolso apontando para transação de outro espaço deve falhar (404).
    const crossReimb = await api('PATCH', `/transactions/${cardRefund.id}`, {
      reimbursesTransactionId: otherExp.id,
    });
    expect(crossReimb.statusCode).toBe(404);

    // Vínculo apontando para transação de outro espaço deve falhar (404).
    const crossLink = await api('PATCH', `/transactions/${cardRefund.id}`, {
      linkedTransactionId: otherExp.id,
    });
    expect(crossLink.statusCode).toBe(404);

    // specialKind: 'third_party' em item de cartão deve aplicar a categoria técnica.
    const markThird = await api('PATCH', `/transactions/${cardRefund.id}`, {
      specialKind: 'third_party',
    });
    expect(markThird.statusCode).toBe(200);
    const cats = (await api('GET', '/categories?includeSystem=true')).json().items as {
      id: string;
      systemKey: string | null;
    }[];
    const thirdPartyCatId = cats.find((c) => c.systemKey === 'third_party')?.id;
    expect(markThird.json().categoryId).toBe(thirdPartyCatId);
    expect(markThird.json().specialKind).toBe('third_party');
    expect((await api('GET', `/transactions/${cardRefund.id}`)).json().specialKind).toBe(
      'third_party',
    );
  });

  it('protects batch delete/settle guards and clears reimbursesTransactionId when recategorizing', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Guarda',
        type: 'checking',
        initialBalance: 50000,
        initialDate: '2026-12-01',
      })
    ).json();
    const incCat = (
      await api('POST', '/categories', { name: 'Freelance Guarda', kind: 'income' })
    ).json();
    const plan = (
      await api('POST', '/installment-plans', {
        description: 'Carnê Guarda',
        accountId: acc.id,
        totalAmount: 20000,
        installments: 2,
        firstDate: '2026-12-01',
        firstDueDate: '2026-12-28',
      })
    ).json();
    const futureEntryId = plan.entries[0].id as string;

    // Batch settle não pode efetivar data futura; batch delete não pode apagar parcela.
    expect(
      (await api('POST', '/transactions/batch', { action: 'settle', ids: [futureEntryId] })).json()
        .affected,
    ).toBe(0);
    expect(
      (await api('POST', '/transactions/batch', { action: 'delete', ids: [futureEntryId] })).json()
        .affected,
    ).toBe(0);

    // Recategorizar um reembolso vinculado para receita comum limpa o vínculo.
    const exp = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'settled',
        amount: 8000,
        date: '2026-12-10',
        description: 'Compra Reimb',
        accountId: acc.id,
      })
    ).json();
    const reimb = (
      await api('POST', '/transactions', {
        type: 'income',
        status: 'settled',
        amount: 3000,
        date: '2026-12-11',
        description: 'Reemb',
        accountId: acc.id,
        reimbursesTransactionId: exp.id,
      })
    ).json();
    await api('POST', '/transactions/batch', {
      action: 'categorize',
      ids: [reimb.id],
      categoryId: incCat.id,
    });
    const after = (await api('GET', `/transactions/${reimb.id}`)).json();
    expect(after.categoryId).toBe(incCat.id);
    expect(after.reimbursesTransactionId).toBeNull();
  });

  it('exposes invoice thirdPartyAmount in cards/invoices/commitments and filters transactions server-side (21.3A)', async () => {
    const acc = (
      await api('POST', '/accounts', {
        name: 'Conta Filtro 21',
        type: 'checking',
        initialBalance: 200000,
        initialDate: '2026-12-01',
      })
    ).json();
    const acc2 = (
      await api('POST', '/accounts', {
        name: 'Conta Destino 21',
        type: 'checking',
        initialBalance: 0,
        initialDate: '2026-12-01',
      })
    ).json();
    const card = (
      await api('POST', '/cards', {
        name: 'Cartão Terceiros 21',
        limitAmount: 500000,
        closingDay: 25,
        dueDay: 5,
        paymentAccountId: acc.id,
      })
    ).json();

    await api('POST', '/transactions', {
      type: 'expense',
      status: 'settled',
      amount: 32000,
      date: '2026-12-10',
      description: 'Compra Minha',
      cardId: card.id,
    });
    const thirdPartyTx = (
      await api('POST', '/transactions', {
        type: 'expense',
        status: 'settled',
        amount: 18000,
        date: '2026-12-11',
        description: 'Compra Amigo',
        cardId: card.id,
        specialKind: 'third_party',
      })
    ).json();
    expect(thirdPartyTx.specialKind).toBe('third_party');

    await api('POST', '/transfers', {
      fromAccountId: acc.id,
      toAccountId: acc2.id,
      amount: 5000,
      date: '2026-12-12',
      description: 'Transf 21',
    });

    const cardsList = (await api('GET', '/cards')).json().items as {
      id: string;
      invoiceToPay: { referenceMonth: string; total: number; thirdPartyAmount: number };
    }[];
    const targetCard = cardsList.find((c) => c.id === card.id);
    expect(targetCard?.invoiceToPay.total).toBe(50000);
    expect(targetCard?.invoiceToPay.thirdPartyAmount).toBe(18000);

    const invDetail = (
      await api('GET', `/cards/${card.id}/invoices/${targetCard?.invoiceToPay.referenceMonth}`)
    ).json();
    expect(invDetail.total).toBe(50000);
    expect(invDetail.thirdPartyAmount).toBe(18000);

    const commitments = (await api('GET', '/commitments?from=2026-12&to=2027-02')).json() as {
      months: { items: { kind: string; cardId: string | null; thirdPartyAmount: number }[] }[];
    };
    const invCommitment = commitments.months
      .flatMap((m) => m.items)
      .find((i) => i.kind === 'invoice' && i.cardId === card.id);
    expect(invCommitment?.thirdPartyAmount).toBe(18000);

    const transfers = (await api('GET', `/transactions?accountId=${acc.id}&transfer=true`)).json()
      .items as { transferId: string | null }[];
    expect(transfers.length).toBeGreaterThanOrEqual(1);
    expect(transfers.every((t) => Boolean(t.transferId))).toBe(true);

    const thirdPartyList = (
      await api('GET', `/transactions?cardId=${card.id}&specialKind=third_party`)
    ).json().items as { id: string }[];
    expect(thirdPartyList.map((t) => t.id)).toEqual([thirdPartyTx.id]);

    const uncategorizedList = (
      await api('GET', `/transactions?cardId=${card.id}&uncategorized=true`)
    ).json().items as { description: string }[];
    expect(uncategorizedList.map((t) => t.description)).toEqual(['Compra Minha']);
  });
});
