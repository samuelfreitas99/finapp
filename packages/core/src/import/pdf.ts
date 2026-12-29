import type { ParsedStatement, StatementEntry } from './index';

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
  /\b(saldo\s+(anterior|atual|final|do\s+dia|disponivel|em\s+conta|bloqueado)|total\s+(de\s+(entradas|saidas)|da\s+fatura)|pagamento\s+minimo|valor\s+total|limite\s+(total|disponivel)|encargos|iof\s+total|resumo\s+d|extrato\s+(de|emitido|conta)|pagina\s+\d+|agencia|conta\s+corrente|titular|cnpj|cpf)\b/i;

function parseBrlCents(raw: string): number | null {
  const cleaned = raw.replace(/r\$/gi, '').replace(/\s+/g, '').trim();
  const isNegative = cleaned.startsWith('-') || cleaned.endsWith('-') || /d$/i.test(cleaned);
  const isPositive = cleaned.startsWith('+') || /c$/i.test(cleaned);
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
 * (Caixa com valor + saldo do dia, Mercado Pago, Nubank, Inter e layouts genéricos).
 * Quando retornar 0 linhas, a API pode acionar a IA local como reserva (15.8).
 */
export function parseBrazilianPdfStatement(
  rawText: string,
  referenceYear = new Date().getUTCFullYear(),
  opts: { invert?: boolean } = {},
): ParsedStatement {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 6);

  const dateGroup = String.raw`(\d{2}\/\d{2}(?:\/\d{2,4})?|\d{2}\s+(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)(?:\s+\d{4})?)`;
  const amountGroup = String.raw`([+-]?\s*(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}\s*[DC+-]?)`;

  // Duas colunas numéricas no fim da linha (ex.: Caixa/BB/Itaú: "<valor> D <saldo> C").
  const twoColRe = new RegExp(`^${dateGroup}\\s+(.+?)\\s+${amountGroup}\\s+${amountGroup}$`, 'i');
  // Uma coluna numérica no fim da linha (ex.: Nubank/Mercado Pago/Inter).
  const oneColRe = new RegExp(`^${dateGroup}\\s+(.+?)\\s+${amountGroup}$`, 'i');

  const entries: StatementEntry[] = [];
  let ledgerBalance: ParsedStatement['ledgerBalance'] = null;

  for (const line of lines) {
    if (IGNORE_RE.test(line)) continue;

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
        ledgerBalance = { amount: runningBal, date };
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

  return { entries, ledgerBalance, error: null };
}
