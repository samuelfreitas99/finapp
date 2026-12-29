import type { LedgerBalance, ParsedStatement, StatementEntry } from './index';

const MONTH_PT: Record<string, string> = {
  jan: '01',
  fev: '02',
  mar: '03',
  abr: '04',
  mai: '05',
  jun: '06',
  jul: '07',
  ago: '08',
  set: '09',
  out: '10',
  nov: '11',
  dez: '12',
};

const IGNORE_RE =
  /\b(saldo\s+(anterior|atual|final|(?:do\s+)?dia|disponivel|em\s+conta|bloqueado)|total\s+(de\s+(entradas|saidas)|da\s+fatura)|pagamento\s+minimo|valor\s+total|limite\s+(total|disponivel)|encargos|iof\s+total|resumo\s+d|extrato\s+(de|emitido|conta)|pagina\s+\d+|agencia|conta\s+corrente|titular|cnpj|cpf)\b/i;

const BALANCE_LINE_RE = /\bsaldo\s+(atual|final|(?:do\s+)?dia|disponivel)\b/i;

function updateBalance(current: LedgerBalance | null, next: LedgerBalance): LedgerBalance {
  if (!current) return next;
  if (next.date && (!current.date || next.date >= current.date)) return next;
  if (!next.date && !current.date) return next;
  return current;
}

function parseBrlCents(raw: string): number | null {
  let cleaned = raw.replace(/r\$/gi, '').replace(/\s+/g, '').trim();
  const inParens = /^\(.*\)$/.test(cleaned);
  if (inParens) cleaned = cleaned.slice(1, -1);
  const isNegative =
    inParens || cleaned.startsWith('-') || cleaned.endsWith('-') || /d$/i.test(cleaned);
  const isPositive = !isNegative && (cleaned.startsWith('+') || /c$/i.test(cleaned));
  const numStr = cleaned
    .replace(/[+\-dcDC]/g, '')
    .replace(/\./g, '')
    .replace(',', '.');
  const num = Number(numStr);
  if (!Number.isFinite(num) || num === 0) return null;
  const cents = Math.round(Math.abs(num) * 100);
  if (isNegative) return -cents;
  if (isPositive) return cents;
  return cents;
}

function normalizeDate(token: string, referenceYear: number): string | null {
  const dmy = /^(\d{2})\/(\d{2})(?:\/(\d{2,4}))?$/.exec(token.trim());
  if (dmy?.[1] && dmy[2]) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const year = dmy[3]
      ? dmy[3].length === 2
        ? 2000 + Number(dmy[3])
        : Number(dmy[3])
      : referenceYear;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const dMon = /^(\d{2})\s+(jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)(?:\s+(\d{4}))?$/i.exec(
    token.trim(),
  );
  if (dMon?.[1] && dMon[2]) {
    const month = MONTH_PT[dMon[2].toLowerCase()];
    if (!month) return null;
    const year = dMon[3] ? Number(dMon[3]) : referenceYear;
    return `${year}-${month}-${dMon[1]}`;
  }
  return null;
}

/**
 * Parser determinístico para texto extraído de extratos e faturas brasileiras em PDF
 * (Caixa com valor + saldo do dia ou layout multilinha, Mercado Pago, Nubank, Inter e genéricos).
 * Quando retornar 0 linhas, a API pode acionar a IA local (texto ou visão) como reserva (15.8).
 */
export function parseBrazilianPdfStatement(
  rawText: string,
  referenceYear = new Date().getUTCFullYear(),
  opts: { invert?: boolean } = {},
): ParsedStatement {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 2);

  const dateGroup = String.raw`(\d{2}\/\d{2}(?:\/\d{2,4})?|\d{2}\s+(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)(?:\s+\d{4})?)`;
  const timeOpt = String.raw`(?:\s*-\s*\d{2}:\d{2}:\d{2})?`;
  const amountGroup = String.raw`(\(?[+-]?\s*(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}\s*[DC+-]?\)?)`;

  // Duas colunas numéricas no fim da linha (ex.: Caixa/BB/Itaú: "<valor> D <saldo> C").
  const twoColRe = new RegExp(
    `^${dateGroup}${timeOpt}\\s+(.+?)\\s+${amountGroup}\\s+${amountGroup}$`,
    'i',
  );
  // Uma coluna numérica no fim da linha (ex.: Nubank/Mercado Pago/Inter).
  const oneColRe = new RegExp(`^${dateGroup}${timeOpt}\\s+(.+?)\\s+${amountGroup}$`, 'i');
  const onlyDateRe = new RegExp(`^${dateGroup}$`, 'i');
  const onlyAmountRe = new RegExp(`^${amountGroup}$`, 'i');
  const inlineDateRe = new RegExp(dateGroup, 'i');
  const allAmountsRe = new RegExp(amountGroup, 'gi');

  const entries: StatementEntry[] = [];
  let explicitBalance: LedgerBalance | null = null;
  let ledgerBalance: LedgerBalance | null = null;
  let lastBalanceDate: string | null = null;

  for (const line of lines) {
    if (BALANCE_LINE_RE.test(line)) {
      const dm = inlineDateRe.exec(line);
      const date = dm?.[1] ? normalizeDate(dm[1], referenceYear) : null;
      if (date) lastBalanceDate = date;
      const parsedAmounts = [...line.matchAll(allAmountsRe)]
        .map((m) => (m[1] ? parseBrlCents(m[1]) : null))
        .filter((v): v is number => v !== null);
      const bal = parsedAmounts.at(-1);
      if (bal !== undefined) {
        explicitBalance = updateBalance(explicitBalance, {
          amount: bal,
          date: date ?? lastBalanceDate,
        });
      }
      continue;
    }
    if (line.length < 6 || IGNORE_RE.test(line)) continue;

    const m2 = twoColRe.exec(line);
    if (m2?.[1] && m2[2] && m2[3] && m2[4]) {
      const date = normalizeDate(m2[1], referenceYear);
      const description = m2[2]
        .replace(/^\d{4,}\s+/, '')
        .replace(/[|]+/g, ' ')
        .trim();
      const amount = parseBrlCents(m2[3]);
      const runningBal = parseBrlCents(m2[4]);
      if (!date || !description || amount === null) continue;
      entries.push({ date, description, amount: opts.invert ? -amount : amount, fitId: null });
      if (runningBal !== null) {
        lastBalanceDate = date;
        ledgerBalance = updateBalance(ledgerBalance, { amount: runningBal, date });
      }
      continue;
    }

    const m1 = oneColRe.exec(line);
    if (!m1?.[1] || !m1[2] || !m1[3]) continue;
    const date = normalizeDate(m1[1], referenceYear);
    const description = m1[2].replace(/[|]+/g, ' ').trim();
    const amount = parseBrlCents(m1[3]);
    if (!date || !description || amount === null) continue;
    entries.push({ date, description, amount: opts.invert ? -amount : amount, fitId: null });
  }

  // Fallback para layouts multilinha (ex.: Caixa mobile onde data, descrição, valor e saldo vêm em linhas separadas).
  if (entries.length === 0) {
    for (let i = 0; i < lines.length; i++) {
      const dateLine = lines[i];
      if (!dateLine || !onlyDateRe.test(dateLine)) continue;
      const date = normalizeDate(dateLine, referenceYear);
      if (!date) continue;

      const descParts: string[] = [];
      let j = i + 1;
      while (j < lines.length && j <= i + 4) {
        const cur = lines[j];
        if (!cur) {
          j++;
          continue;
        }
        if (onlyAmountRe.test(cur) || onlyDateRe.test(cur)) break;
        if (!IGNORE_RE.test(cur)) descParts.push(cur);
        j++;
      }

      const amtLine = lines[j];
      if (!amtLine || !onlyAmountRe.test(amtLine) || descParts.length === 0) continue;
      const description = descParts
        .join(' ')
        .replace(/^\d{4,}\s+/, '')
        .replace(/[|]+/g, ' ')
        .trim();
      if (!description || IGNORE_RE.test(description)) {
        i = j;
        continue;
      }
      const amount = parseBrlCents(amtLine);
      if (amount === null) continue;
      entries.push({ date, description, amount: opts.invert ? -amount : amount, fitId: null });

      const balLine = lines[j + 1];
      if (balLine && onlyAmountRe.test(balLine)) {
        const runningBal = parseBrlCents(balLine);
        if (runningBal !== null) {
          ledgerBalance = { amount: runningBal, date };
        }
        i = j + 1;
      } else {
        i = j;
      }
    }
  }

  const finalBalance = explicitBalance
    ? { amount: explicitBalance.amount, date: explicitBalance.date ?? ledgerBalance?.date ?? null }
    : ledgerBalance;

  return { entries, ledgerBalance: finalBalance, error: null };
}
