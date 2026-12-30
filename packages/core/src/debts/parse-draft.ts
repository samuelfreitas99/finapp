import { clampDay, parseISODate, type ISODate } from '../dates';
import type { Cents } from '../money';
import type { DebtSystem } from './index';

export type DebtDraftKind =
  | 'bank_loan'
  | 'financing'
  | 'property'
  | 'personal_loan'
  | 'card_loan'
  | 'third_party_card'
  | 'agreement'
  | 'consortium'
  | 'other';

export interface DebtDraft {
  direction: 'i_owe' | 'owed_to_me';
  kind: DebtDraftKind;
  name: string;
  institution: string | null;
  system: DebtSystem;
  principal: Cents | null;
  installmentAmount: Cents | null;
  installments: number | null;
  paidInstallments: number;
  ratePercent: number | null;
  rateBase: 'monthly' | 'annual';
  dueDay: number | null;
  firstDueDate: ISODate | null;
  notes: string | null;
  missing: string[];
}

const KNOWN_BANKS: [RegExp, string][] = [
  [/\bnubank\b/i, 'Nubank'],
  [/\bita[uú]\b/i, 'Itaú'],
  [/\bbradesco\b/i, 'Bradesco'],
  [/\bsantander\b/i, 'Santander'],
  [/\bcaixa\b|\bcef\b/i, 'Caixa'],
  [/\bbanco\s+do\s+brasil\b|\bbb\b/i, 'Banco do Brasil'],
  [/\binter\b/i, 'Inter'],
  [/\bc6\b/i, 'C6 Bank'],
  [/\bmercado\s+pago\b/i, 'Mercado Pago'],
  [/\bpagbank\b|\bpagseguro\b/i, 'PagBank'],
  [/\bsicoob\b/i, 'Sicoob'],
  [/\bsicredi\b/i, 'Sicredi'],
  [/\bbtg\b/i, 'BTG'],
  [/\bxp\b/i, 'XP'],
  [/\bpicpay\b/i, 'PicPay'],
  [/\bbv\b/i, 'BV'],
  [/\bpan\b/i, 'Banco Pan'],
  [/\bsafra\b/i, 'Safra'],
];

function parsePtAmountToCents(raw: string, multiplier = ''): Cents | null {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return null;
  let value: number;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    value = Number(cleaned.replace(/\./g, '').replace(',', '.'));
  } else if (cleaned.includes(',')) {
    value = Number(cleaned.replace(',', '.'));
  } else if (/^\d{1,3}(\.\d{3})+$/.test(cleaned)) {
    value = Number(cleaned.replace(/\./g, ''));
  } else {
    value = Number(cleaned);
  }
  if (!Number.isFinite(value) || value <= 0) return null;
  const mult = multiplier.toLowerCase();
  if (mult === 'mil' || mult === 'k') value *= 1000;
  return Math.round(value * 100);
}

function nextDueForDay(day: number, today: ISODate): ISODate {
  const t = parseISODate(today);
  let year = t.year;
  let month = t.month;
  if (day <= t.day) {
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return clampDay(year, month, day);
}

function cleanLabel(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
    .trim();
}

/**
 * Interpreta uma descrição em português de dívida, empréstimo ou financiamento
 * para pré-preencher o formulário de cadastro (somente leitura / rascunho).
 */
export function parseDebtDraft(text: string, today: ISODate): DebtDraft {
  const raw = text.trim();
  const normalized = raw.toLowerCase();

  let direction: 'i_owe' | 'owed_to_me' = 'i_owe';
  if (
    /\bemprestei\b|\bme\s+deve\b|\btenho\s+a\s+receber\b|\bemprestado\s+(?:para|pro|pra)\b/i.test(
      raw,
    ) &&
    !/\bpeguei\s+emprestado\b|\bemprestei\s+o\s+cart[aã]o\b/i.test(raw)
  ) {
    direction = 'owed_to_me';
  }

  let kind: DebtDraftKind = 'bank_loan';
  if (
    /\b(?:im[oó]vel|apartamento|ap[eê]|casa)\b.*\bna\s+planta\b|\bna\s+planta\b|\bconstrutora\b/i.test(
      raw,
    )
  ) {
    kind = 'property';
  } else if (/\bcons[oó]rcio\b/i.test(raw)) {
    kind = 'consortium';
  } else if (/\bcart[aã]o\s+de\s+terceiro\b|\bemprestei\s+(?:o|meu)\s+cart[aã]o\b/i.test(raw)) {
    kind = 'third_party_card';
  } else if (/\bempr[eé]stimo\s+(?:no|do)\s+cart[aã]o\b/i.test(raw)) {
    kind = 'card_loan';
  } else if (/\bacordo\b|\bnegocia[cç][aã]o\b|\bdesenrola\b|\bserasa\b/i.test(raw)) {
    kind = 'agreement';
  } else if (
    /\bfinanciamento\b|\bfinanciei\b|\bfinanciado\b|\bcarro\b|\bmoto\b|\bve[ií]culo\b|\bim[oó]vel\b|\bapartamento\b/i.test(
      raw,
    )
  ) {
    kind = 'financing';
  } else if (
    direction === 'owed_to_me' ||
    /\bpeguei\s+emprestado\s+(?:com|do|da)\b|\bempr[eé]stimo\s+pessoal\b|\b(?:amigo|irm[aã]o|irm[aã]|m[aã]e|pai|tio|tia|primo|prima|namorad[oa]|espos[oa])\b/i.test(
      raw,
    )
  ) {
    kind = 'personal_loan';
  }

  let institution: string | null = null;
  const accentFolded = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const [re, label] of KNOWN_BANKS) {
    if (re.test(raw) || re.test(accentFolded)) {
      institution = label;
      break;
    }
  }
  if (!institution && (kind === 'personal_loan' || kind === 'third_party_card')) {
    const personMatch = raw.match(
      /\b(?:para\s+o|para\s+a|para|pro|pra|com\s+o|com\s+a|com|do|da)\s+([A-ZÁÀÂÃÉÈÊÍÌÓÒÔÕÚÙÇ][a-záàâãéèêíìóòôõúùç]+(?:\s+[A-ZÁÀÂÃÉÈÊÍÌÓÒÔÕÚÙÇ][a-záàâãéèêíìóòôõúùç]+)?)/,
    );
    if (personMatch && personMatch[1]) {
      const candidate = cleanLabel(personMatch[1]);
      if (
        !/\b(?:banco|cart[aã]o|casa|carro|moto|m[eê]s|ano|dia|hoje|amanh[aã])\b/i.test(candidate)
      ) {
        institution = candidate;
      }
    }
  }

  // Taxa de juros
  let ratePercent: number | null = null;
  let rateBase: 'monthly' | 'annual' = 'monthly';
  const rateMatch = raw.match(
    /(?:juros|taxa)?\s*(?:de\s+)?(\d{1,3}(?:[.,]\d{1,3})?)\s*%\s*(a\.?\s*a\.?|ao\s+ano|a\.?\s*m\.?|ao\s+m[eê]s)?/i,
  );
  if (rateMatch && rateMatch[1]) {
    const val = Number(rateMatch[1].replace(',', '.'));
    if (Number.isFinite(val) && val > 0 && val < 100) {
      ratePercent = val;
      if (rateMatch[2] && /ano|a\.?\s*a/i.test(rateMatch[2])) {
        rateBase = 'annual';
      }
    }
  }

  // Parcelas pagas (extraídas primeiro para não confundir com o total)
  let paidInstallments = 0;
  let textForTotal = raw;
  const paidMatch = raw.match(/\bj[aá]\s+paguei\s+(\d{1,3})\b|\bpaguei\s+(\d{1,3})\s+parcelas?\b/i);
  if (paidMatch) {
    const n = Number(paidMatch[1] ?? paidMatch[2]);
    if (n >= 0 && n <= 600) {
      paidInstallments = n;
      textForTotal = textForTotal.replace(paidMatch[0], ' ');
    }
  }
  const leftMatch = textForTotal.match(/\bfaltam\s+(\d{1,3})\s*(?:parcelas?|meses|x)?\b/i);
  if (leftMatch) {
    textForTotal = textForTotal.replace(leftMatch[0], ' ');
  }

  // Parcelas totais
  let installments: number | null = null;
  const instPatterns = [
    /\bem\s+(\d{1,3})\s*(?:x|vezes|parcelas?|meses)\b/i,
    /\b(\d{1,3})\s*x\b/i,
    /\b(\d{1,3})\s*(?:parcelas?|vezes|meses)\b/i,
  ];
  for (const re of instPatterns) {
    const m = textForTotal.match(re);
    if (m) {
      const n = Number(m[1]);
      if (n >= 1 && n <= 600) {
        installments = n;
        break;
      }
    }
  }

  if (leftMatch && !installments) {
    const left = Number(leftMatch[1]);
    if (left >= 1 && left <= 600) {
      installments = left + paidInstallments;
    }
  } else if (leftMatch && installments && paidInstallments === 0) {
    const left = Number(leftMatch[1]);
    if (left >= 0 && left < installments) {
      paidInstallments = installments - left;
    }
  }

  // Valor da parcela vs valor principal
  let installmentAmount: Cents | null = null;
  const instAmtPatterns = [
    /\bparcelas?\s+de\s+(?:r\$\s*)?(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k)?/i,
    /(?:r\$\s*)?(\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k)?\s*(?:por\s+m[eê]s|\/\s*m[eê]s|cada(?:\s+parcela)?)/i,
  ];
  for (const re of instAmtPatterns) {
    const m = raw.match(re);
    if (m && m[1]) {
      const cents = parsePtAmountToCents(m[1], m[2]);
      if (cents) {
        installmentAmount = cents;
        break;
      }
    }
  }

  let principal: Cents | null = null;
  const amountMatches = [
    ...raw.matchAll(
      /(?:r\$\s*)(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k)?|\b(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k|reais)\b/gi,
    ),
  ];
  for (const m of amountMatches) {
    const num = m[1] ?? m[3] ?? '';
    const mult = m[2] ?? (m[4] && /mil|k/i.test(m[4]) ? m[4] : '');
    const cents = parsePtAmountToCents(num, mult);
    if (!cents) continue;
    if (installmentAmount && cents === installmentAmount) continue;
    principal = cents;
    break;
  }

  if (!principal && !installmentAmount) {
    const bareMatch = raw.match(
      /\b(?:emprestei|financiei|peguei|empr[eé]stimo|acordo|financiamento|valor)\s+(?:de\s+)?(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k)?\b/i,
    );
    if (bareMatch && bareMatch[1]) {
      const cents = parsePtAmountToCents(bareMatch[1], bareMatch[2]);
      if (cents) principal = cents;
    }
  }

  // Sistema de amortização
  let system: DebtSystem = 'fixed';
  if (/\bsac\b/i.test(raw)) {
    system = 'sac';
  } else if (/\bprice\b/i.test(raw)) {
    system = 'price';
  } else if (ratePercent !== null && principal !== null) {
    system = 'price';
  }

  // Vencimento
  let dueDay: number | null = null;
  let firstDueDate: ISODate | null = null;
  const fullDateMatch = raw.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (fullDateMatch) {
    const day = Number(fullDateMatch[1]);
    const month = Number(fullDateMatch[2]);
    let year = fullDateMatch[3] ? Number(fullDateMatch[3]) : parseISODate(today).year;
    if (year < 100) year += 2000;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const iso = clampDay(year, month, day);
      firstDueDate = iso;
      dueDay = Number(iso.slice(8, 10));
    }
  }
  if (!firstDueDate) {
    const dayMatch = raw.match(/\b(?:todo\s+dia|vence\s+dia|vencimento\s+dia|dia)\s+(\d{1,2})\b/i);
    if (dayMatch) {
      const day = Number(dayMatch[1]);
      if (day >= 1 && day <= 31) {
        dueDay = day;
        firstDueDate = nextDueForDay(day, today);
      }
    }
  }

  // Nome amigável
  let name: string;
  if (kind === 'property') {
    name = 'Imóvel na planta';
  } else if (kind === 'financing') {
    if (/\bmoto\b/i.test(normalized)) name = 'Financiamento moto';
    else if (/\bcarro\b|\bve[ií]culo\b/i.test(normalized)) name = 'Financiamento carro';
    else if (/\bim[oó]vel\b|\bapartamento\b|\bcasa\b/i.test(normalized))
      name = 'Financiamento imóvel';
    else name = institution ? `Financiamento ${institution}` : 'Financiamento';
  } else if (kind === 'personal_loan') {
    name = institution ? `Empréstimo ${institution}` : 'Empréstimo pessoal';
  } else if (kind === 'consortium') {
    name = institution ? `Consórcio ${institution}` : 'Consórcio';
  } else if (kind === 'agreement') {
    name = institution ? `Acordo ${institution}` : 'Acordo';
  } else if (kind === 'card_loan') {
    name = institution ? `Empréstimo cartão ${institution}` : 'Empréstimo no cartão';
  } else if (kind === 'third_party_card') {
    name = institution ? `Cartão (${institution})` : 'Cartão de terceiro';
  } else {
    name = institution ? `Empréstimo ${institution}` : 'Empréstimo bancário';
  }

  const missing: string[] = [];
  if (!installments) missing.push('número de parcelas');
  if (system === 'sac' || system === 'price') {
    if (!principal) missing.push('valor financiado');
    if (ratePercent === null) missing.push('taxa de juros');
  } else if (!installmentAmount && !principal) {
    missing.push('valor da parcela ou total');
  }
  if (!firstDueDate) missing.push('data do próximo vencimento');

  return {
    direction,
    kind,
    name,
    institution,
    system,
    principal,
    installmentAmount,
    installments,
    paidInstallments,
    ratePercent,
    rateBase,
    dueDay,
    firstDueDate,
    notes: raw.length > 0 ? raw : null,
    missing,
  };
}
