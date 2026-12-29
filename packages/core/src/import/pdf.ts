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
  /\b(saldo\s+(anterior|atual|final|do\s+dia|disponivel|em\s+conta|bloqueado)|total\s+de\s+(entradas|saidas)|resumo\s+d|extrato\s+(de|emitido|conta)|pagina\s+\d+|agencia|conta\s+corrente|titular|cnpj|cpf)\b/i;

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
 * Parser determinístico para texto extraído de extratos bancários brasileiros em PDF
 * (Nubank, Mercado Pago, Caixa, Inter e layouts genéricos `DD/MM(/AAAA) <descrição> <valor>`).
 * Quando retornar 0 linhas, a API pode acionar a IA local como reserva (15.8).
 */
export function parseBrazilianPdfStatement(
  rawText: string,
  referenceYear = new Date().getUTCFullYear(),
): ParsedStatement {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 6);

  const entries: StatementEntry[] = [];
  // Ex.: "15/12/2026 MERCADO CARREFOUR -150,90" ou "15/12 PADARIA R$ 18,50 D" ou "03 DEZ 2026 Pix João +R$ 200,00"
  const lineRe =
    /^(\d{2}\/\d{2}(?:\/\d{2,4})?|\d{2}\s+(?:jan|fev|mar|abr|mai|jun|jul|ago|set|out|nov|dez)(?:\s+\d{4})?)\s+(.+?)\s+([+-]?\s*(?:R\$\s*)?\d{1,3}(?:\.\d{3})*,\d{2}\s*[DC+-]?)$/i;

  for (const line of lines) {
    if (IGNORE_RE.test(line)) continue;
    const m = lineRe.exec(line);
    if (!m?.[1] || !m[2] || !m[3]) continue;
    const date = normalizeDate(m[1], referenceYear);
    const description = m[2].replace(/[|]+/g, ' ').trim();
    const amount = parseBrlCents(m[3]);
    if (!date || !description || amount === null) continue;
    entries.push({ date, description, amount, fitId: null });
  }

  return { entries, ledgerBalance: null, error: null };
}
