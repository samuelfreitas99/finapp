import { describe, expect, it } from 'vitest';
import { summarizeThirdParty } from './index';

describe('summarizeThirdParty (22.2 #1)', () => {
  it('groups by contact, pix counterparty or cleaned description and computes net balances', () => {
    const summary = summarizeThirdParty([
      {
        id: '1',
        date: '2026-12-05',
        description: 'Compra para Maria',
        type: 'expense',
        amount: 20000,
        contactName: 'Maria Silva',
        pixCounterparty: null,
        accountName: null,
        cardName: 'Nubank',
        invoiceMonth: '2026-12',
      },
      {
        id: '2',
        date: '2026-12-10',
        description: 'Pix recebido Maria',
        type: 'income',
        amount: 12000,
        contactName: null,
        pixCounterparty: 'maria silva',
        accountName: 'Nubank',
        cardName: null,
        invoiceMonth: null,
      },
      {
        id: '3',
        date: '2026-12-12',
        description: 'Transferência recebida pelo Pix João Souza',
        type: 'income',
        amount: 30000,
        contactName: null,
        pixCounterparty: null,
        accountName: 'Nubank',
        cardName: null,
        invoiceMonth: null,
      },
      {
        id: '4',
        date: '2026-12-13',
        description: 'Compra farmácia Ana',
        type: 'expense',
        amount: 5000,
        contactName: 'Ana',
        pixCounterparty: null,
        accountName: 'Nubank',
        cardName: null,
        invoiceMonth: null,
      },
      {
        id: '5',
        date: '2026-12-14',
        description: 'Devolução Ana',
        type: 'income',
        amount: 5000,
        contactName: 'Ana',
        pixCounterparty: null,
        accountName: 'Nubank',
        cardName: null,
        invoiceMonth: null,
      },
    ]);

    expect(summary.totalPaid).toBe(25000);
    expect(summary.totalReceived).toBe(47000);
    expect(summary.netBalance).toBe(22000);
    expect(summary.pendingReceivable).toBe(8000); // Maria deve 80,00
    expect(summary.pendingPayable).toBe(30000); // João enviou 300,00
    expect(summary.openGroupsCount).toBe(2);
    expect(summary.groups[0]?.key).toBe('joao souza');
    expect(summary.groups[0]?.net).toBe(30000);
    expect(summary.groups[1]?.net).toBe(-8000);
    expect(summary.groups[2]?.net).toBe(0);
  });
});
