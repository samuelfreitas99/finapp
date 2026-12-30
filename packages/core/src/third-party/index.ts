import { normalizeText, stripStatementBoilerplate } from '../import';
import type { Cents } from '../money';
import type { ISODate } from '../dates';

export interface ThirdPartyEntry {
  id: string;
  date: ISODate;
  description: string;
  type: 'income' | 'expense';
  amount: Cents;
  contactName: string | null;
  pixCounterparty: string | null;
  accountName: string | null;
  cardName: string | null;
  invoiceMonth: string | null;
}

export interface ThirdPartyGroup {
  key: string;
  label: string;
  paid: Cents;
  received: Cents;
  /** `received - paid`: negativo = a receber; positivo = a repassar; 0 = quitado. */
  net: Cents;
  entries: ThirdPartyEntry[];
}

export interface ThirdPartySummary {
  totalPaid: Cents;
  totalReceived: Cents;
  netBalance: Cents;
  pendingReceivable: Cents;
  pendingPayable: Cents;
  openGroupsCount: number;
  groups: ThirdPartyGroup[];
}

const UNKNOWN_LABEL = 'Sem identificação';

function labelForEntry(entry: ThirdPartyEntry): string {
  const contact = entry.contactName?.trim();
  if (contact) return contact;
  const pix = entry.pixCounterparty?.trim();
  if (pix) return pix;
  const cleaned = stripStatementBoilerplate(entry.description).trim();
  if (cleaned.length >= 2) return cleaned;
  return UNKNOWN_LABEL;
}

/**
 * Agrupa lançamentos de terceiros em trânsito por pessoa/origem e calcula
 * quanto foi pago, recebido e o saldo líquido pendente (22.2 #1).
 */
export function summarizeThirdParty(entries: readonly ThirdPartyEntry[]): ThirdPartySummary {
  const map = new Map<string, ThirdPartyGroup>();

  for (const entry of entries) {
    const label = labelForEntry(entry);
    const key = label === UNKNOWN_LABEL ? '__unknown__' : normalizeText(label) || '__unknown__';
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        label,
        paid: 0,
        received: 0,
        net: 0,
        entries: [],
      };
      map.set(key, group);
    }
    if (entry.type === 'expense') group.paid += entry.amount;
    else group.received += entry.amount;
    group.net = group.received - group.paid;
    group.entries.push(entry);
  }

  let totalPaid = 0;
  let totalReceived = 0;
  let pendingReceivable = 0;
  let pendingPayable = 0;
  let openGroupsCount = 0;

  const groups = [...map.values()].map((g) => {
    totalPaid += g.paid;
    totalReceived += g.received;
    if (g.net < 0) {
      pendingReceivable += -g.net;
      openGroupsCount += 1;
    } else if (g.net > 0) {
      pendingPayable += g.net;
      openGroupsCount += 1;
    }
    return {
      ...g,
      entries: [...g.entries].sort(
        (a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id),
      ),
    };
  });

  // Ordena: primeiro quem tem maior saldo pendente absoluto, depois ordem alfabética.
  groups.sort((a, b) => {
    const absDiff = Math.abs(b.net) - Math.abs(a.net);
    if (absDiff !== 0) return absDiff;
    return a.label.localeCompare(b.label, 'pt-BR');
  });

  return {
    totalPaid,
    totalReceived,
    netBalance: totalReceived - totalPaid,
    pendingReceivable,
    pendingPayable,
    openGroupsCount,
    groups,
  };
}
