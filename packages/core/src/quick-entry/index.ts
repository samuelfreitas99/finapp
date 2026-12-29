import { addDays, clampDay, type ISODate } from '../dates';
import { normalizeText } from '../import';
import type { Cents } from '../money';

export type QuickEntryKind =
  | 'expense'
  | 'income'
  | 'transfer'
  | 'loan_given'
  | 'loan_received'
  | 'reimbursement'
  | 'third_party';

export interface QuickEntryNamed {
  id: string;
  name: string;
  kind?: 'income' | 'expense';
}

export interface QuickEntryContext {
  today: ISODate;
  accounts: readonly QuickEntryNamed[];
  cards: readonly QuickEntryNamed[];
  categories: readonly QuickEntryNamed[];
  contacts: readonly QuickEntryNamed[];
}

export interface ParsedQuickEntry {
  kind: QuickEntryKind;
  amount: Cents | null;
  description: string;
  date: ISODate;
  accountId: string | null;
  toAccountId: string | null;
  cardId: string | null;
  categoryId: string | null;
  contactId: string | null;
  installments: number | null;
  missingFields: string[];
  confidence: number;
}

function parseAmountCents(text: string): Cents | null {
  // Remove datas dd/mm(/aaaa) e parcelas "3x" antes de procurar valor monetário.
  const cleaned = text
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b(?:em\s+)?\d{1,2}\s*(?:x|vezes)\b/gi, ' ')
    .replace(/\bdia\s+\d{1,2}\b/gi, ' ');

  const match =
    /(?:r\$\s*)?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})\b|\d+)(?:\s*reais?)?/i.exec(
      cleaned,
    );
  if (!match?.[1]) return null;
  const raw = match[1];
  let normalized: string;
  if (raw.includes(',') && raw.includes('.')) {
    normalized = raw.replace(/\./g, '').replace(',', '.');
  } else if (raw.includes(',')) {
    normalized = raw.replace(',', '.');
  } else if (/^\d{1,3}(\.\d{3})+$/.test(raw)) {
    normalized = raw.replace(/\./g, '');
  } else {
    normalized = raw;
  }
  const value = Number(normalized);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * 100);
}

function parseDate(text: string, today: ISODate): ISODate {
  const norm = normalizeText(text);
  if (/\banteontem\b/.test(norm)) return addDays(today, -2);
  if (/\bontem\b/.test(norm)) return addDays(today, -1);
  if (/\bdepois de amanha\b/.test(norm)) return addDays(today, 2);
  if (/\bamanha\b/.test(norm)) return addDays(today, 1);
  if (/\bhoje\b/.test(norm)) return today;

  const dmy = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(norm);
  if (dmy?.[1] && dmy[2]) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    let year = Number(today.slice(0, 4));
    if (dmy[3]) year = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return clampDay(year, month, day);
    }
  }

  const dayOfMonth = /\bdia\s+(\d{1,2})\b/.exec(norm);
  if (dayOfMonth?.[1]) {
    const day = Number(dayOfMonth[1]);
    if (day >= 1 && day <= 31) {
      const year = Number(today.slice(0, 4));
      const month = Number(today.slice(5, 7));
      return clampDay(year, month, day);
    }
  }

  return today;
}

function parseInstallments(text: string): number | null {
  const m = /\b(?:em\s+)?(\d{1,2})\s*(?:x|vezes)\b/i.exec(text);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return n >= 2 && n <= 48 ? n : null;
}

function findNamed(normText: string, list: readonly QuickEntryNamed[]): QuickEntryNamed | null {
  const matches = list
    .map((item) => ({ item, norm: normalizeText(item.name) }))
    .filter((x) => x.norm.length >= 3 && normText.includes(x.norm))
    .sort((a, b) => b.norm.length - a.norm.length);
  return matches[0]?.item ?? null;
}

const CATEGORY_SYNONYMS: Record<string, readonly string[]> = {
  mercado: ['mercado', 'supermercado', 'atacadao', 'assai', 'carrefour', 'feira'],
  alimentacao: ['restaurante', 'almoco', 'jantar', 'lanche', 'ifood', 'padaria', 'cafe', 'pizza'],
  transporte: ['uber', '99', 'combustivel', 'gasolina', 'onibus', 'metro', 'estacionamento'],
  'contas da casa': ['internet', 'energia', 'luz', 'agua', 'gas', 'vivo', 'claro', 'aluguel'],
  saude: ['farmacia', 'remedio', 'consulta', 'medico', 'dentista', 'exame'],
  salario: ['salario', 'pagamento', 'holerite', 'freelance', 'freela'],
  assinaturas: ['netflix', 'spotify', 'amazon prime', 'assinatura', 'streaming'],
};

function findCategory(
  normText: string,
  categories: readonly QuickEntryNamed[],
  expectedKind: 'income' | 'expense',
): QuickEntryNamed | null {
  const filtered = categories.filter((c) => !c.kind || c.kind === expectedKind);
  const direct = findNamed(normText, filtered);
  if (direct) return direct;
  for (const [targetName, keywords] of Object.entries(CATEGORY_SYNONYMS)) {
    if (keywords.some((k) => normText.includes(k))) {
      const cat = filtered.find((c) => normalizeText(c.name) === targetName);
      if (cat) return cat;
    }
  }
  return null;
}

function buildDiacriticInsensitivePattern(raw: string): string {
  return raw
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/a/gi, '[aáàâãä]')
    .replace(/e/gi, '[eéèêë]')
    .replace(/i/gi, '[iíìîï]')
    .replace(/o/gi, '[oóòôõö]')
    .replace(/u/gi, '[uúùûü]')
    .replace(/c/gi, '[cç]');
}

/**
 * Parser determinístico em português do Brasil para lançamentos por texto.
 * Exemplos: "Gastei 52,90 no mercado hoje pelo Nubank", "Emprestei 200 reais para João",
 * "Transferi 500 do Itaú para o Nubank", "Recebi 3.000 de salário".
 */
export function parseQuickEntry(text: string, ctx: QuickEntryContext): ParsedQuickEntry {
  const trimmed = text.trim();
  const norm = normalizeText(trimmed);

  let kind: QuickEntryKind = 'expense';
  if (/\b(transferi|transferir|transferencia|mandei\s+.*\s+para)\b/.test(norm)) {
    kind = 'transfer';
  } else if (/\b(emprestei|emprestar)\b/.test(norm)) {
    kind = 'loan_given';
  } else if (/\b(peguei\s+emprestado|recebi\s+emprestado|emprestimo\s+recebido)\b/.test(norm)) {
    kind = 'loan_received';
  } else if (/\b(reembolso|reembolsaram|ressarcimento)\b/.test(norm)) {
    kind = 'reimbursement';
  } else if (
    /\b(conta\s+de\s+terceir|pagar\s+conta\s+d[aoe]|dinheiro\s+de\s+terceir)\b/.test(norm)
  ) {
    kind = 'third_party';
  } else if (/\b(recebi|ganhei|salario|vendi|rendimento|receita)\b/.test(norm)) {
    kind = 'income';
  }

  const amount = parseAmountCents(trimmed);
  const date = parseDate(trimmed, ctx.today);
  const installments = parseInstallments(trimmed);

  let accountId: string | null = null;
  let toAccountId: string | null = null;
  let cardId: string | null = null;
  const matchedNames: string[] = [];

  if (kind === 'transfer') {
    const positions = ctx.accounts
      .map((a) => ({ id: a.id, name: a.name, idx: norm.indexOf(normalizeText(a.name)) }))
      .filter((p) => p.idx >= 0)
      .sort((a, b) => a.idx - b.idx);
    accountId = positions[0]?.id ?? null;
    toAccountId = positions[1]?.id ?? null;
    if (positions[0]) matchedNames.push(positions[0].name);
    if (positions[1]) matchedNames.push(positions[1].name);
  } else {
    const useCard = /\b(cartao|credito|no\s+credito)\b/.test(norm);
    const matchedCard = findNamed(norm, ctx.cards);
    const matchedAcc = findNamed(norm, ctx.accounts);
    if (useCard && matchedCard) {
      cardId = matchedCard.id;
      matchedNames.push(matchedCard.name);
    } else if (matchedAcc) {
      accountId = matchedAcc.id;
      matchedNames.push(matchedAcc.name);
    } else if (matchedCard) {
      cardId = matchedCard.id;
      matchedNames.push(matchedCard.name);
    }
  }

  const catKind = kind === 'income' || kind === 'reimbursement' ? 'income' : 'expense';
  const category =
    kind === 'expense' || kind === 'income' ? findCategory(norm, ctx.categories, catKind) : null;
  const contact = findNamed(norm, ctx.contacts);

  let desc = trimmed
    .replace(
      /^(?:por favor[, ]*)?(?:quero\s+|preciso\s+|pode\s+|poderia\s+|gostaria\s+de\s+)?(?:lan[cç]ar|registrar|anotar|adicionar|criar|crie|lan[cç]a|lance|registra|registre|anota|anote|adiciona|adicione|gastei|paguei|comprei|recebi|ganhei|transferi|emprestei)\s+/i,
      '',
    )
    .replace(
      /^(?:(?:um|uma|novo|nova)\s+)?(?:lan[cç]amento|despesa|receita|gasto|transfer[eê]ncia)\b\s*/i,
      '',
    )
    // Remove expressões completas de data antes de remover números soltos.
    .replace(/\b(?:no\s+)?(?:dia|em)\s+\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/gi, ' ')
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, ' ')
    .replace(/\b(?:no\s+)?dia\s+\d{1,2}\b/gi, ' ')
    .replace(/(^|\s)depois\s+de\s+amanh[aã](?=\s|$|[.,;:!?])/gi, ' ')
    .replace(/(^|\s)(?:hoje|ontem|anteontem|amanh[aã])(?=\s|$|[.,;:!?])/gi, ' ')
    // Remove parcelas e valores monetários.
    .replace(/\b(?:em\s+)?\d{1,2}\s*(?:x|vezes)\b/gi, ' ')
    .replace(/(?:r\$\s*)?\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})\b|\b\d+\b/gi, ' ');

  for (const name of matchedNames.sort((a, b) => b.length - a.length)) {
    const pattern = buildDiacriticInsensitivePattern(name);
    if (pattern.length >= 3) {
      desc = desc.replace(new RegExp(`(^|\\s)${pattern}(?=\\s|$|[.,;:!?])`, 'gi'), ' ');
    }
  }

  const cleanDesc = desc
    .replace(
      /(^|\s)(?:reais|real|cart[aã]o|cr[eé]dito|no|na|nos|nas|de|do|da|dos|das|pelo|pela|pelos|pelas|em|para|com|o|a|os|as|um|uma)(?=\s|$|[.,;:!?])/gi,
      ' ',
    )
    .replace(/^[.,;:!?\-–—/\s]+|[.,;:!?\-–—/\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  const missingFields: string[] = [];
  if (!amount) missingFields.push('amount');
  if (!cleanDesc) missingFields.push('description');
  if (kind === 'transfer' && (!accountId || !toAccountId)) missingFields.push('accounts');
  if (
    kind !== 'transfer' &&
    kind !== 'loan_given' &&
    kind !== 'loan_received' &&
    !accountId &&
    !cardId
  ) {
    missingFields.push('accountOrCard');
  }
  if ((kind === 'expense' || kind === 'income') && !category) missingFields.push('category');

  const baseConfidence = 1 - missingFields.length * 0.2;
  return {
    kind,
    amount,
    description: cleanDesc ? cleanDesc.charAt(0).toUpperCase() + cleanDesc.slice(1, 80) : '',
    date,
    accountId,
    toAccountId,
    cardId,
    categoryId: category?.id ?? null,
    contactId: contact?.id ?? null,
    installments,
    missingFields,
    confidence: Math.max(0.1, Number(baseConfidence.toFixed(2))),
  };
}
