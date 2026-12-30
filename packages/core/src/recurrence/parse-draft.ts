import type { Cents } from '../money';
import type { DayRule, Frequency } from './index';

export interface RecurrenceDraft {
  type: 'income' | 'expense' | 'transfer';
  description: string;
  amount: Cents | null;
  frequency: Frequency;
  interval: number;
  dayRule: DayRule | null;
  variableAmount: boolean;
  accountHint: string | null;
  toAccountHint: string | null;
  categoryHint: string | null;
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
  [/\bcaixinha\b|\bcofrinho\b|\breserva\b/i, 'Reserva'],
];

const CATEGORY_HINTS: [RegExp, string][] = [
  [/\bsal[aá]rio\b|\badiantamento\b|\bfolha\b/i, 'Salário'],
  [/\bfreelance\b|\bfreela\b|\bcomiss[aã]o\b/i, 'Freelance'],
  [/\bluz\b|\benergia\b|\bcemig\b|\benel\b|\bcopel\b|\bcpfl\b/i, 'Energia'],
  [/\b[aá]gua\b|\bsabesp\b|\bsanepar\b|\bcopasa\b/i, 'Água'],
  [/\binternet\b|\bwifi\b|\bfibra\b|\bclaro\b|\bvivo\b|\btim\b/i, 'Internet'],
  [/\baluguel\b|\bcondom[ií]nio\b|\biptu\b/i, 'Moradia'],
  [/\bacademia\b|\bsmart\s?fit\b|\bgympass\b|\bwellhub\b/i, 'Saúde'],
  [
    /\bnetflix\b|\bspotify\b|\bprime\b|\bdisney\b|\bhbo\b|\bmax\b|\byoutube\b|\bassinatura\b/i,
    'Assinaturas',
  ],
  [/\bseguro\b/i, 'Seguro'],
  [/\bfaculdade\b|\bescola\b|\bcurso\b|\bmensalidade\b/i, 'Educação'],
];

function parseAmountCents(raw: string, multiplier = ''): Cents | null {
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
  if (multiplier && /mil|k/i.test(multiplier)) value *= 1000;
  return Math.round(value * 100);
}

/**
 * Interpreta uma frase em português para pré-preencher o formulário de recorrências
 * ("Salário 3500 no 5º dia útil", "Internet R$ 119,90 todo dia 10", etc.).
 */
export function parseRecurrenceDraft(text: string): RecurrenceDraft {
  const raw = text.trim();
  let type: 'income' | 'expense' | 'transfer' = 'expense';
  if (
    /\b(?:transfiro|transferir|transfer[eê]ncia|guardo|guardar|mando\s+todo\s+m[eê]s|dep[oó]sito\s+autom[aá]tico)\b/i.test(
      raw,
    )
  ) {
    type = 'transfer';
  } else if (
    /\b(?:sal[aá]rio|recebo|receber|freelance|freela|comiss[aã]o|rendimento|adiantamento|pr[oó]-labore|aposentadoria|pens[aã]o\s+recebida|aluguel\s+recebido)\b/i.test(
      raw,
    )
  ) {
    type = 'income';
  }

  // Frequência e intervalo
  let frequency: Frequency = 'monthly';
  let interval = 1;
  const everyNMatch = raw.match(/\ba\s+cada\s+(\d{1,2})\s+mes(?:es)?\b/i);
  if (everyNMatch) {
    frequency = 'every_n_months';
    interval = Math.max(1, Number(everyNMatch[1]));
  } else if (/\btrimestral\b/i.test(raw)) {
    frequency = 'every_n_months';
    interval = 3;
  } else if (/\bsemestral\b/i.test(raw)) {
    frequency = 'every_n_months';
    interval = 6;
  } else if (/\b(?:anual|todo\s+ano|por\s+ano)\b/i.test(raw)) {
    frequency = 'yearly';
  } else if (/\bquinzenal\b/i.test(raw)) {
    frequency = 'weekly';
    interval = 2;
  } else if (/\b(?:semanal|toda\s+semana|por\s+semana)\b/i.test(raw)) {
    frequency = 'weekly';
    interval = 1;
  }

  // Regra do dia
  let dayRule: DayRule | null = null;
  if (/\b[uú]ltimo\s+dia\s+[uú]til\b/i.test(raw)) {
    dayRule = { kind: 'last_business_day' };
  } else {
    const nthMatch = raw.match(/\b(\d{1,2})\s*(?:º|o|°)?\s*dia\s+[uú]til\b/i);
    if (nthMatch) {
      const n = Number(nthMatch[1]);
      if (n >= 1 && n <= 23) dayRule = { kind: 'nth_business_day', n };
    } else if (/\bquinto\s+dia\s+[uú]til\b/i.test(raw)) {
      dayRule = { kind: 'nth_business_day', n: 5 };
    } else {
      const dayMatch = raw.match(/\b(?:todo\s+dia|vence\s+dia|dia)\s+(\d{1,2})\b/i);
      if (dayMatch) {
        const day = Number(dayMatch[1]);
        if (day >= 1 && day <= 31) dayRule = { kind: 'fixed_day', day };
      }
    }
  }

  const variableAmount =
    /\b(?:vari[aá]vel|varia|aproximadamente|aprox\.?|em\s+torno\s+de|cerca\s+de|m[eé]dia\s+de)\b/i.test(
      raw,
    );

  // Valor
  let amount: Cents | null = null;
  const amountRegex =
    /(?:r\$\s*)(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k)?|\b(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(mil|k|reais)?\b/gi;
  const dayToken =
    dayRule?.kind === 'fixed_day'
      ? dayRule.day
      : dayRule?.kind === 'nth_business_day'
        ? dayRule.n
        : null;
  for (const m of raw.matchAll(amountRegex)) {
    const full = m[0];
    if (!full) continue;
    const idx = m.index ?? 0;
    const prefix = raw.slice(Math.max(0, idx - 12), idx).toLowerCase();
    const suffix = raw.slice(idx + full.length, idx + full.length + 12).toLowerCase();
    const isExplicit = /r\$|mil|k|reais/i.test(full);
    if (
      !isExplicit &&
      (/\bdia\s*$/.test(prefix) ||
        /cada\s*$/.test(prefix) ||
        /^\s*(?:º|o|°|dia|mes|mês|anos?|semanas?)/.test(suffix))
    ) {
      continue;
    }
    const rawNum = m[1] ?? m[3] ?? '';
    const mult = m[2] ?? (m[4] && /mil|k/i.test(m[4]) ? m[4] : '');
    if (!isExplicit && dayToken !== null && Number(rawNum) === dayToken && Number(rawNum) <= 31) {
      continue;
    }
    const cents = parseAmountCents(rawNum, mult);
    if (cents && (isExplicit || cents >= 1000 || rawNum.includes(',') || rawNum.includes('.'))) {
      amount = cents;
      break;
    }
  }

  // Bancos / contas
  let accountHint: string | null = null;
  let toAccountHint: string | null = null;
  if (type === 'transfer') {
    const fromTo = raw.match(
      /\b(?:do|da|de)\s+([a-záàâãéèêíìóòôõúùç0-9 ]+?)\s+(?:para|pro|pra)\s+(?:o|a)?\s*([a-záàâãéèêíìóòôõúùç0-9 ]+?)(?:\s+(?:todo|dia|no|na|r\$|\d)|$)/i,
    );
    if (fromTo && fromTo[1] && fromTo[2]) {
      accountHint = fromTo[1].trim();
      toAccountHint = fromTo[2].trim();
    }
  }
  if (!accountHint) {
    for (const [re, label] of KNOWN_BANKS) {
      if (re.test(raw)) {
        accountHint = label;
        break;
      }
    }
  }

  // Categoria
  let categoryHint: string | null = null;
  if (type !== 'transfer') {
    for (const [re, label] of CATEGORY_HINTS) {
      if (re.test(raw)) {
        categoryHint = label;
        break;
      }
    }
  }

  // Descrição limpa
  let description = raw
    .replace(
      /(?:r\$\s*)?\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?\s*(?:mil|k|reais)?/gi,
      (match, offset) => {
        const pre = raw.slice(Math.max(0, offset - 8), offset).toLowerCase();
        if (/\bdia\s*$/.test(pre) || /cada\s*$/.test(pre)) return match;
        return ' ';
      },
    )
    .replace(
      /\b(?:todo\s+m[eê]s|todo\s+ano|toda\s+semana|a\s+cada\s+\d+\s+mes(?:es)?|trimestral|semestral|quinzenal|semanal|anual)\b/gi,
      ' ',
    )
    .replace(
      /\b(?:[uú]ltimo\s+dia\s+[uú]til|\d{1,2}\s*(?:º|o|°)?\s*dia\s+[uú]til|quinto\s+dia\s+[uú]til|todo\s+dia\s+\d{1,2}|vence\s+dia\s+\d{1,2}|dia\s+\d{1,2})\b/gi,
      ' ',
    )
    .replace(
      /\b(?:vari[aá]vel|aproximadamente|aprox\.?|em\s+torno\s+de|cerca\s+de|m[eé]dia\s+de)\b/gi,
      ' ',
    )
    .replace(
      /\b(?:na|no|pelo|pela|via)\s+(?:nubank|ita[uú]|bradesco|santander|caixa|inter|c6|mercado\s+pago|pagbank|sicoob|sicredi)\b/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, '')
    .trim();

  if (!description) {
    description =
      categoryHint ??
      (type === 'income'
        ? 'Receita fixa'
        : type === 'transfer'
          ? 'Transferência programada'
          : 'Despesa fixa');
  } else {
    description = description.charAt(0).toUpperCase() + description.slice(1);
  }

  const missing: string[] = [];
  if (!amount) missing.push('valor');
  if (frequency !== 'weekly' && !dayRule) missing.push('dia do mês ou dia útil');

  return {
    type,
    description,
    amount,
    frequency,
    interval,
    dayRule,
    variableAmount,
    accountHint,
    toAccountHint,
    categoryHint,
    missing,
  };
}
