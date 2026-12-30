import {
  normalizeText,
  type LedgerBalance,
  type ParsedStatement,
  type StatementEntry,
} from './index';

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

function parseBrlCentsWithSign(raw: string): { amount: number; explicitSign: boolean } | null {
  let cleaned = raw.replace(/r\$/gi, '').replace(/\s+/g, '').trim();
  const inParens = /^\(.*\)$/.test(cleaned);
  if (inParens) cleaned = cleaned.slice(1, -1);
  const isNegative =
    inParens || cleaned.startsWith('-') || cleaned.endsWith('-') || /d$/i.test(cleaned);
  const isPositive = !isNegative && (cleaned.startsWith('+') || /c$/i.test(cleaned));
  const stripped = cleaned.replace(/[+\-dcDC]/g, '');
  // Aritmética inteira exata (sem float): aceita formato BR (1.234,56) ou ponto decimal (1234.56).
  let intPart: string;
  let fracPart = '00';
  if (stripped.includes(',')) {
    const [i = '', f = ''] = stripped.split(',');
    if (stripped.split(',').length > 2) return null;
    intPart = i.replace(/\./g, '');
    fracPart = f;
  } else if (/^\d+\.\d{1,2}$/.test(stripped)) {
    const [i = '', f = ''] = stripped.split('.');
    intPart = i;
    fracPart = f;
  } else {
    intPart = stripped.replace(/\./g, '');
  }
  if (!/^\d+$/.test(intPart) || !/^\d{0,2}$/.test(fracPart)) return null;
  const cents = Number(intPart) * 100 + Number(fracPart.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents === 0) return null;
  const explicitSign = isNegative || isPositive;
  return { amount: isNegative ? -cents : cents, explicitSign };
}

function parseBrlCents(raw: string): number | null {
  return parseBrlCentsWithSign(raw)?.amount ?? null;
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

const SECTION_SUMMARY_RE = /\btotal\s+de\s+(entradas|saidas)\b/;
const SECTION_NOISE_RE =
  /\b(movimentacoes|extrato\s+de|saldo\s+inicial|saldo\s+final|valores\s+em\s+r\$|ouvidoria|atendimento|nubank|nu\s+pagamentos)\b/;

function inferDirectionSign(normDesc: string): number {
  if (/\b(recebid[ao]|resgate|estorno|rendimento|credito|reembolso|devolucao)\b/.test(normDesc)) {
    return 1;
  }
  if (
    /\b(enviad[ao]|pagamento|pagto|pgto|compra|debito|aplicacao|saque|tarifa|iof)\b/.test(normDesc)
  ) {
    return -1;
  }
  return 1;
}

/**
 * Parser dedicado para extratos agrupados por dia e seção (ex.: Nubank Conta PDF:
 * "07 NOV 2026 Total de saídas - 534,25", seguido das linhas individuais de Pix/compras).
 * Nunca emite linhas de resumo ("Total de saídas" / "Total de entradas").
 */
function parseSectionGroupedPdf(
  lines: string[],
  referenceYear: number,
  invert: boolean,
  dateGroup: string,
  amountGroup: string,
): ParsedStatement {
  const leadingDateRe = new RegExp(`^${dateGroup}(?:\\s+(.*))?$`, 'i');
  const trailingAmtRe = new RegExp(`^(.+?)\\s+${amountGroup}$`, 'i');
  const onlyAmtRe = new RegExp(`^${amountGroup}$`, 'i');
  const inlineDateRe = new RegExp(dateGroup, 'i');
  const allAmountsRe = new RegExp(amountGroup, 'gi');

  const entries: StatementEntry[] = [];
  let explicitBalance: LedgerBalance | null = null;
  let currentDate: string | null = null;
  let sectionSign = 0;
  let pendingDesc: string[] = [];

  for (const line of lines) {
    const norm = normalizeText(line);

    if (BALANCE_LINE_RE.test(norm)) {
      const dm = inlineDateRe.exec(line);
      const date = dm?.[1] ? normalizeDate(dm[1], referenceYear) : currentDate;
      const amts = [...line.matchAll(allAmountsRe)]
        .map((m) => (m[1] ? parseBrlCents(m[1]) : null))
        .filter((v): v is number => v !== null);
      const bal = amts.at(-1);
      if (bal !== undefined) {
        explicitBalance = updateBalance(explicitBalance, { amount: bal, date });
      }
      pendingDesc = [];
      continue;
    }

    const dm = leadingDateRe.exec(line);
    if (dm?.[1]) {
      const parsedDate = normalizeDate(dm[1], referenceYear);
      if (parsedDate) {
        currentDate = parsedDate;
        pendingDesc = [];
        const rest = (dm[2] ?? '').trim();
        const normRest = normalizeText(rest);
        if (/\btotal\s+de\s+saidas\b/.test(normRest)) {
          sectionSign = -1;
          continue;
        }
        if (/\btotal\s+de\s+entradas\b/.test(normRest)) {
          sectionSign = 1;
          continue;
        }
        if (!rest || IGNORE_RE.test(normRest) || SECTION_NOISE_RE.test(normRest)) {
          continue;
        }
        const mAmt = trailingAmtRe.exec(rest);
        if (mAmt?.[1] && mAmt[2]) {
          const rawAmt = mAmt[2];
          const parsedAmt = parseBrlCents(rawAmt);
          if (parsedAmt !== null) {
            const hasExplicitSign = /[+\-dDcC()]/.test(rawAmt);
            const sign = hasExplicitSign
              ? Math.sign(parsedAmt)
              : sectionSign !== 0
                ? sectionSign
                : inferDirectionSign(normalizeText(mAmt[1]));
            const signed = sign * Math.abs(parsedAmt);
            entries.push({
              date: currentDate,
              description: mAmt[1].replace(/[|]+/g, ' ').trim(),
              amount: invert ? -signed : signed,
              fitId: null,
            });
          }
        } else {
          pendingDesc.push(rest);
        }
        continue;
      }
    }

    if (/\btotal\s+de\s+saidas\b/.test(norm)) {
      sectionSign = -1;
      pendingDesc = [];
      continue;
    }
    if (/\btotal\s+de\s+entradas\b/.test(norm)) {
      sectionSign = 1;
      pendingDesc = [];
      continue;
    }
    if (IGNORE_RE.test(norm) || SECTION_NOISE_RE.test(norm)) {
      continue;
    }
    if (!currentDate) continue;

    if (onlyAmtRe.test(line) && pendingDesc.length > 0) {
      const parsedAmt = parseBrlCents(line);
      if (parsedAmt !== null) {
        const desc = pendingDesc.join(' - ').replace(/[|]+/g, ' ').trim();
        const hasExplicitSign = /[+\-dDcC()]/.test(line);
        const sign = hasExplicitSign
          ? Math.sign(parsedAmt)
          : sectionSign !== 0
            ? sectionSign
            : inferDirectionSign(normalizeText(desc));
        const signed = sign * Math.abs(parsedAmt);
        entries.push({
          date: currentDate,
          description: desc,
          amount: invert ? -signed : signed,
          fitId: null,
        });
      }
      pendingDesc = [];
      continue;
    }

    const mTrail = trailingAmtRe.exec(line);
    if (mTrail?.[1] && mTrail[2]) {
      const rawAmt = mTrail[2];
      const parsedAmt = parseBrlCents(rawAmt);
      if (parsedAmt !== null) {
        const fullDesc = [...pendingDesc, mTrail[1].replace(/[|]+/g, ' ').trim()]
          .filter(Boolean)
          .join(' - ');
        const hasExplicitSign = /[+\-dDcC()]/.test(rawAmt);
        const sign = hasExplicitSign
          ? Math.sign(parsedAmt)
          : sectionSign !== 0
            ? sectionSign
            : inferDirectionSign(normalizeText(fullDesc));
        const signed = sign * Math.abs(parsedAmt);
        entries.push({
          date: currentDate,
          description: fullDesc,
          amount: invert ? -signed : signed,
          fitId: null,
        });
        pendingDesc = [];
        continue;
      }
    }

    if (line.length >= 3 && pendingDesc.length < 2) {
      pendingDesc.push(line);
    }
  }

  return { entries, ledgerBalance: explicitBalance, error: null };
}

/**
 * Parser determinístico para texto extraído de extratos e faturas brasileiras em PDF
 * (Caixa com valor + saldo do dia ou layout multilinha, Nubank Conta agrupado por seção,
 * Mercado Pago, Inter e genéricos).
 * Quando retornar 0 linhas, a API pode acionar OCR/IA local como reserva (15.8).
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

  // Extrato Nubank Conta agrupado por "Total de entradas" / "Total de saídas".
  if (SECTION_SUMMARY_RE.test(normalizeText(rawText))) {
    const grouped = parseSectionGroupedPdf(
      lines,
      referenceYear,
      Boolean(opts.invert),
      dateGroup,
      amountGroup,
    );
    if (grouped.entries.length > 0) return grouped;
  }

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
    const normLine = normalizeText(line);
    if (BALANCE_LINE_RE.test(normLine)) {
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
    if (line.length < 6 || IGNORE_RE.test(normLine)) continue;

    const m2 = twoColRe.exec(line);
    if (m2?.[1] && m2[2] && m2[3] && m2[4]) {
      const date = normalizeDate(m2[1], referenceYear);
      const description = m2[2]
        .replace(/^\d{4,}\s+/, '')
        .replace(/[|]+/g, ' ')
        .trim();
      const parsed = parseBrlCentsWithSign(m2[3]);
      const runningBal = parseBrlCents(m2[4]);
      if (!date || !description || !parsed) continue;
      const signed = parsed.explicitSign
        ? parsed.amount
        : inferDirectionSign(normalizeText(description)) * Math.abs(parsed.amount);
      entries.push({ date, description, amount: opts.invert ? -signed : signed, fitId: null });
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
    const parsed = parseBrlCentsWithSign(m1[3]);
    if (!date || !description || !parsed) continue;
    const signed = parsed.explicitSign
      ? parsed.amount
      : inferDirectionSign(normalizeText(description)) * Math.abs(parsed.amount);
    entries.push({ date, description, amount: opts.invert ? -signed : signed, fitId: null });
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
      const parsed = parseBrlCentsWithSign(amtLine);
      if (!parsed) continue;
      const signed = parsed.explicitSign
        ? parsed.amount
        : inferDirectionSign(normalizeText(description)) * Math.abs(parsed.amount);
      entries.push({ date, description, amount: opts.invert ? -signed : signed, fitId: null });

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
