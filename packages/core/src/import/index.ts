import type { Cents } from '../money';
import type { ISODate } from '../dates';

/**
 * Importação de extratos (OFX e CSV): leitura, chave de deduplicação e regras de categoria.
 * Funções puras; quem chama compara com o que já existe e grava.
 */

export interface StatementEntry {
  date: ISODate;
  /** Com sinal: negativo = saída. */
  amount: Cents;
  description: string;
  /** Identificador do banco (FITID do OFX), quando existe. */
  fitId: string | null;
}

export interface LedgerBalance {
  /** Saldo informado pelo banco, em centavos (pode ser negativo). */
  amount: Cents;
  /** Data de referência do saldo (`DTASOF`), quando presente. */
  date: ISODate | null;
}

export interface ParsedStatement {
  entries: StatementEntry[];
  /** Saldo de fechamento informado no arquivo (OFX `<LEDGERBAL>`), quando existe. */
  ledgerBalance?: LedgerBalance | null;
  /** Mensagem para o usuário quando o arquivo não pôde ser lido. */
  error: string | null;
}

/** Minúsculas, sem acento e com espaços simples. */
export function normalizeText(text: string): string {
  return text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Valor de extrato em centavos, sem `float`. Aceita "1.234,56", "-1234.56", "R$ 10",
 * "1,234.56", "(25,90)" (negativo). Retorna `null` se não for um valor.
 */
export function parseStatementAmount(input: string): Cents | null {
  let text = input.replace(/R\$/gi, '').replace(/\s/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1);
  }
  if (text.startsWith('-')) {
    negative = !negative;
    text = text.slice(1);
  } else if (text.startsWith('+')) {
    text = text.slice(1);
  }
  if (!/^[\d.,]+$/.test(text) || !/\d/.test(text)) return null;

  const lastComma = text.lastIndexOf(',');
  const lastDot = text.lastIndexOf('.');
  let decimalAt = -1;
  if (lastComma >= 0 && lastDot >= 0) {
    decimalAt = Math.max(lastComma, lastDot);
  } else if (lastComma >= 0) {
    decimalAt = text.length - lastComma - 1 === 3 && text.split(',').length > 2 ? -1 : lastComma;
  } else if (lastDot >= 0) {
    const digitsAfter = text.length - lastDot - 1;
    // "1.234" é milhar (padrão BR); "12.5" e "12.50" são decimais.
    decimalAt = digitsAfter === 3 ? -1 : lastDot;
  }
  const intRaw = decimalAt >= 0 ? text.slice(0, decimalAt) : text;
  const fracRaw = decimalAt >= 0 ? text.slice(decimalAt + 1) : '';
  const intDigits = intRaw.replace(/[.,]/g, '');
  if (!/^\d*$/.test(intDigits) || !/^\d{0,2}$/.test(fracRaw)) return null;
  const cents = Number(intDigits || '0') * 100 + Number(fracRaw.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents)) return null;
  return negative && cents !== 0 ? -cents : cents;
}

/** Data `dd/mm/aaaa`, `dd/mm/aa`, `dd-mm-aaaa`, `aaaa-mm-dd` ou `aaaammdd` → `YYYY-MM-DD`. */
export function parseStatementDate(input: string): ISODate | null {
  const text = input.trim();
  let y: number;
  let m: number;
  let d: number;
  let match = /^(\d{4})-(\d{2})-(\d{2})/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})/.exec(text);
  if (match) {
    [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  } else {
    match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(text);
    if (!match) return null;
    d = Number(match[1]);
    m = Number(match[2]);
    y = Number(match[3]);
    if (y < 100) y += 2000;
  }
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return null;
  }
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

/** Extrato OFX (SGML da maioria dos bancos brasileiros ou XML): um item por `<STMTTRN>`. */
export function parseOFX(text: string): ParsedStatement {
  const blocks = text.match(/<STMTTRN>[\s\S]*?(?:<\/STMTTRN>|(?=<STMTTRN>|<\/BANKTRANLIST>|$))/gi);
  if (!blocks) {
    return { entries: [], error: 'Não encontrei lançamentos neste arquivo OFX.' };
  }
  const field = (block: string, tag: string): string | null => {
    const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block);
    return m?.[1] ? decodeEntities(m[1].trim()) : null;
  };
  const entries: StatementEntry[] = [];
  for (const block of blocks) {
    const date = parseStatementDate(field(block, 'DTPOSTED') ?? '');
    const amount = parseStatementAmount(field(block, 'TRNAMT') ?? '');
    if (!date || amount === null || amount === 0) continue;
    const name = field(block, 'NAME');
    const memo = field(block, 'MEMO');
    const description =
      name && memo && normalizeText(memo) !== normalizeText(name)
        ? `${name} ${memo}`
        : (name ?? memo ?? '');
    entries.push({
      date,
      amount,
      description: description.replace(/\s+/g, ' ').trim() || 'Lançamento importado',
      fitId: field(block, 'FITID'),
    });
  }
  const ledgerMatch = /<LEDGERBAL>([\s\S]*?)(?:<\/LEDGERBAL>|(?=<AVAILBAL>|<\/STMTRS>|$))/i.exec(
    text,
  );
  let ledgerBalance: LedgerBalance | null = null;
  if (ledgerMatch?.[1]) {
    const balAmt = parseStatementAmount(field(ledgerMatch[1], 'BALAMT') ?? '');
    if (balAmt !== null) {
      ledgerBalance = {
        amount: balAmt,
        date: parseStatementDate(field(ledgerMatch[1], 'DTASOF') ?? ''),
      };
    }
  }
  return entries.length
    ? { entries, ledgerBalance, error: null }
    : { entries, ledgerBalance, error: 'Nenhum lançamento válido no arquivo OFX.' };
}

/** Linhas de CSV com aspas (`"a;b"`, `""`), na vírgula, ponto e vírgula ou tab. */
export function splitCSV(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const ch = src.charAt(i);
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

function detectDelimiter(text: string): string {
  const header = text.replace(/^\uFEFF/, '').split(/\r?\n/, 1)[0] ?? '';
  const counts = [';', '\t', ','].map((d) => [d, header.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] > 0 ? best[0] : ',';
}

const ALIASES = {
  date: ['data', 'date', 'dt', 'data lancamento', 'data mov', 'data movimento', 'data da compra'],
  description: [
    'descricao',
    'historico',
    'lancamento',
    'memo',
    'description',
    'title',
    'estabelecimento',
    'titulo',
    'detalhes',
    'nome',
  ],
  typeHistory: ['historico', 'tipo', 'operacao', 'transaction type'],
  detail: [
    'descricao',
    'favorecido',
    'beneficiario',
    'estabelecimento',
    'detalhes',
    'nome',
    'title',
    'memo',
    'reference id',
  ],
  amount: ['valor', 'amount', 'quantia', 'valor (r$)', 'valor r$'],
  debit: ['debito', 'saida', 'saidas', 'debit', 'valor debito'],
  credit: ['credito', 'entrada', 'entradas', 'credit', 'valor credito'],
} as const;

function findColumn(headers: string[], aliases: readonly string[]): number {
  const exact = headers.findIndex((h) => aliases.includes(h));
  if (exact >= 0) return exact;
  return headers.findIndex((h) => aliases.some((a) => h.startsWith(a) || h.includes(` ${a}`)));
}

/**
 * Extrato em CSV com cabeçalho. Reconhece colunas de data, descrição e valor (ou
 * débito/crédito) pelos nomes comuns dos bancos. Quando há coluna de histórico/tipo
 * e outra de descrição/favorecido, combina ambas para preservar quem recebeu o Pix.
 */
export function parseCSVStatement(text: string, { invert = false } = {}): ParsedStatement {
  const rows = splitCSV(text, detectDelimiter(text));
  const headerRow = rows[0];
  if (!headerRow || rows.length < 2) {
    return { entries: [], error: 'O arquivo CSV está vazio ou sem linhas de lançamento.' };
  }
  const headers = headerRow.map(normalizeText);
  const dateCol = findColumn(headers, ALIASES.date);
  const descCol = findColumn(headers, ALIASES.description);
  const typeCol = findColumn(headers, ALIASES.typeHistory);
  const detailCol = findColumn(headers, ALIASES.detail);
  const amountCol = findColumn(headers, ALIASES.amount);
  const debitCol = findColumn(headers, ALIASES.debit);
  const creditCol = findColumn(headers, ALIASES.credit);
  const hasAmount = amountCol >= 0 || (debitCol >= 0 && creditCol >= 0);
  if (dateCol < 0 || !hasAmount) {
    return {
      entries: [],
      error: `Não reconheci as colunas (data, descrição, valor). Colunas do arquivo: ${headerRow
        .map((h) => h.trim())
        .join(', ')}.`,
    };
  }
  const entries: StatementEntry[] = [];
  for (const row of rows.slice(1)) {
    const date = parseStatementDate(row[dateCol] ?? '');
    if (!date) continue;
    let amount: Cents | null;
    if (amountCol >= 0) {
      amount = parseStatementAmount(row[amountCol] ?? '');
    } else {
      const credit = parseStatementAmount(row[creditCol] ?? '') ?? 0;
      const debit = parseStatementAmount(row[debitCol] ?? '') ?? 0;
      amount = Math.abs(credit) - Math.abs(debit);
    }
    if (amount === null || amount === 0) continue;
    const typePart = typeCol >= 0 ? (row[typeCol] ?? '').replace(/\s+/g, ' ').trim() : '';
    const detailPart = detailCol >= 0 ? (row[detailCol] ?? '').replace(/\s+/g, ' ').trim() : '';
    let description: string;
    if (typePart && detailPart && typeCol !== detailCol) {
      const normType = normalizeText(typePart);
      const normDetail = normalizeText(detailPart);
      description =
        normDetail === normType || normDetail.includes(normType)
          ? detailPart
          : normType.includes(normDetail)
            ? typePart
            : `${typePart} - ${detailPart}`;
    } else {
      description =
        typePart ||
        detailPart ||
        (descCol >= 0 ? (row[descCol] ?? '') : '').replace(/\s+/g, ' ').trim();
    }
    entries.push({
      date,
      amount: invert ? -amount : amount,
      description: description || 'Lançamento importado',
      fitId: null,
    });
  }
  return entries.length
    ? { entries, ledgerBalance: null, error: null }
    : { entries, ledgerBalance: null, error: 'Nenhum lançamento válido no arquivo CSV.' };
}

/**
 * Chaves de deduplicação, uma por item, na ordem de entrada.
 * - Com FITID único no arquivo: `fit:<id>`.
 * - Com FITID repetido no mesmo arquivo (ex.: compra e estornos parciais do Nubank):
 *   ordena deterministicamente (débito antes de crédito, depois data ASC, valor ASC)
 *   para não depender da ordem do arquivo: o primeiro recebe `fit:<id>` e os demais
 *   `fit:<id>|<data>|<valor>` (adicionando `#n` apenas se ainda houver colisão exata).
 * - Sem FITID: `data|valor|descrição`, com contador para itens idênticos no mesmo arquivo.
 */
export function importKeys(entries: readonly StatementEntry[]): string[] {
  const result = new Array<string>(entries.length).fill('');
  const fitGroups = new Map<string, number[]>();
  const seen = new Map<string, number>();

  entries.forEach((e, idx) => {
    if (e.fitId) {
      const list = fitGroups.get(e.fitId);
      if (list) list.push(idx);
      else fitGroups.set(e.fitId, [idx]);
      return;
    }
    const base = `${e.date}|${e.amount}|${normalizeText(e.description).slice(0, 80)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    result[idx] = `${base}#${n}`;
  });

  for (const [fitId, indices] of fitGroups) {
    if (indices.length === 1) {
      const only = indices[0];
      if (only !== undefined) result[only] = `fit:${fitId}`;
      continue;
    }
    const sorted = [...indices].sort((ia, ib) => {
      const a = entries[ia];
      const b = entries[ib];
      if (!a || !b) return ia - ib;
      const dirA = a.amount < 0 ? 0 : 1;
      const dirB = b.amount < 0 ? 0 : 1;
      if (dirA !== dirB) return dirA - dirB;
      if (a.date !== b.date) return a.date.localeCompare(b.date);
      if (a.amount !== b.amount) return a.amount - b.amount;
      return ia - ib;
    });
    const seenSub = new Map<string, number>();
    sorted.forEach((idx, pos) => {
      const e = entries[idx];
      if (!e) return;
      if (pos === 0) {
        result[idx] = `fit:${fitId}`;
        return;
      }
      const subBase = `fit:${fitId}|${e.date}|${e.amount}`;
      const n = (seenSub.get(subBase) ?? 0) + 1;
      seenSub.set(subBase, n);
      result[idx] = n === 1 ? subBase : `${subBase}#${n}`;
    });
  }

  return result;
}

export interface CategoryRuleLike {
  id: string;
  /** Trecho que a descrição deve conter (sem diferenciar maiúsculas e acentos). */
  pattern: string;
  categoryId: string;
}

const BOILERPLATE_PREFIX_RE =
  /^(?:transferencia\s+(?:enviada|recebida)(?:\s+pelo\s+pix)?|transferencia\s+entre\s+contas|reembolso\s+recebido(?:\s+pelo\s+pix)?|devolucao\s+(?:pix\s+)?(?:recebida|enviada)|(?:qr\s*code\s+)?pix\s+(?:enviado|recebido)(?:\s+pelo\s+qr\s*code)?|compra\s+(?:no\s+)?(?:debito|credito)(?:\s+via\s+nupay)?|compra\s+com\s+cartao|pagamento\s+(?:de\s+boleto(?:\s+efetuado)?|efetuado|recebido|de\s+conta|de\s+fatura)|debito\s+automatico|ted\s+(?:enviada|recebida)|doc\s+(?:enviado|recebido)|estorno\s+de|credito\s+de|cred\s+pix(?:\s+chave)?|deb\s+pix|pix\s+qrs|pag\s+boleto)\s*(?:[-–—:]\s*|\s+)/;

const BOILERPLATE_SUFFIX_RE =
  /\s*[-–—]\s*(?:[•*]{2,}|\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}|\d{3}\.\d{3}\.\d{3}-\d{2}|cpf\b|cnpj\b|bco\b|banco\b|nu\s+pagamentos\b|mercado\s+pago\s+ip\b|pagseguro\s+internet\b|caixa\s+economica\b)[\s\S]*$/;

const RULE_STOPWORDS = new Set([
  'via',
  'pelo',
  'pela',
  'com',
  'por',
  'dos',
  'das',
  'para',
  'no',
  'na',
  'nos',
  'nas',
  'de',
  'da',
  'do',
  'em',
  'ao',
  'aos',
  'ltda',
  'sa',
  'me',
  'epp',
  'eireli',
]);

/**
 * Remove prefixos operacionais dos bancos brasileiros ("Transferência enviada pelo Pix -",
 * "Compra no débito -", "Pagamento de boleto efetuado -", etc.) e sufixos de CPF/CNPJ/banco,
 * preservando o nome real do estabelecimento ou favorecido.
 */
export function stripStatementBoilerplate(description: string): string {
  let s = normalizeText(description);
  for (let i = 0; i < 3; i++) {
    const next = s.replace(BOILERPLATE_PREFIX_RE, '').trim();
    if (next === s) break;
    s = next;
  }
  s = s.replace(BOILERPLATE_SUFFIX_RE, '').replace(/\s+agencia:\s*[\s\S]*$/, '');
  return s
    .replace(/^[\s"'«»()[\]:–—-]+|[\s"'«»()[\]:–—-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Indica se um padrão de regra contém apenas texto operacional genérico (ex.:
 * "transferencia enviada pelo", "compra no debito", "pagamento recebido"), sem nenhum
 * identificador real de estabelecimento/favorecido.
 */
export function isGenericRulePattern(pattern: string): boolean {
  const cleaned = stripStatementBoilerplate(pattern);
  if (!cleaned) return true;
  const tokens = cleaned
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3 && !NOISE_TOKENS.has(t) && !RULE_STOPWORDS.has(t));
  return tokens.length === 0;
}

/**
 * Similaridade de trigramas compatível com `pg_trgm` (0..1) sobre texto normalizado.
 */
export function trigramSimilarity(a: string, b: string): number {
  const trigrams = (input: string) => {
    const s = normalizeText(input);
    if (s.length < 2) return new Set<string>();
    const padded = `  ${s} `;
    const set = new Set<string>();
    for (let i = 0; i <= padded.length - 3; i++) {
      set.add(padded.slice(i, i + 3));
    }
    return set;
  };
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const g of ta) {
    if (tb.has(g)) inter++;
  }
  return inter / (ta.size + tb.size - inter);
}

/**
 * Regra que casa com a descrição: ignora regras genéricas de prefixo bancário e vence o
 * trecho específico mais longo.
 */
export function matchCategoryRule<T extends CategoryRuleLike>(
  description: string,
  rules: readonly T[],
): T | null {
  const cleanText = stripStatementBoilerplate(description);
  const rawText = normalizeText(description);
  let best: T | null = null;
  let bestLen = 0;
  for (const rule of rules) {
    const pattern = normalizeText(rule.pattern);
    if (pattern.length <= bestLen || isGenericRulePattern(pattern)) continue;
    if ((cleanText && cleanText.includes(pattern)) || rawText.includes(pattern)) {
      best = rule;
      bestLen = pattern.length;
    }
  }
  return best;
}

/**
 * Trecho sugerido para uma regra: remove prefixos/sufixos bancários e números e mantém até
 * 3 palavras significativas ("Transferência enviada pelo Pix - UBER DO BRASIL - 17.895..." → "uber").
 * Retorna string vazia para linhas puramente genéricas ("Pagamento recebido", "Crédito em conta").
 */
export function suggestRulePattern(description: string): string {
  const cleaned = stripStatementBoilerplate(description);
  if (!cleaned) return '';
  const words = cleaned
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/\d/.test(w));
  const meaningful = words.filter((w) => !NOISE_TOKENS.has(w) && !RULE_STOPWORDS.has(w));
  const candidate = meaningful.slice(0, 3).join(' ');
  return isGenericRulePattern(candidate) ? '' : candidate;
}

export interface PossibleDuplicate {
  date: ISODate;
  amount: Cents;
}

/**
 * Existe um lançamento do mesmo valor perto da data (tolerância em dias)? Pega o que a
 * pessoa já lançou à mão e que o banco compensou um ou dois dias depois.
 */
export function hasNearbyMatch(
  entry: PossibleDuplicate,
  existing: readonly PossibleDuplicate[],
  toleranceDays = 2,
): boolean {
  const t = Date.parse(`${entry.date}T00:00:00Z`);
  return existing.some(
    (e) =>
      e.amount === entry.amount &&
      Math.abs(Date.parse(`${e.date}T00:00:00Z`) - t) <= toleranceDays * 86_400_000,
  );
}

export interface ReconcileEntry {
  date: ISODate;
  /** Com sinal: + entrada, − saída. */
  amount: Cents;
  /** Descrição opcional usada apenas como desempate leve entre previstos próximos. */
  description?: string;
  /** Entrada vinda de conta própria em banco não cadastrado (ex.: portabilidade de salário). */
  isSalaryPortability?: boolean;
}

export interface ReconcileCandidate extends ReconcileEntry {
  id: string;
  status: 'planned' | 'settled';
  /**
   * O valor pode mudar: previsto estimado (conta variável, salário que muda) ou parcela de
   * dívida/carnê (correção por índice, juros de atraso, desconto). Aceita diferença no valor.
   */
  estimated: boolean;
  /** Parcela de financiamento/dívida (aceita variação maior, ex.: Juros de Obra). */
  isDebt?: boolean;
  /** Parcela de parcelamento de cartão (aceita diferença pequena de centavos ao conciliar). */
  isInstallment?: boolean;
  /** Previsto cadastrado em outra conta do mesmo espaço (penalizado para preferir a mesma conta). */
  otherAccount?: boolean;
  /** Já veio de uma importação (tem `import_key`). */
  imported: boolean;
}

/**
 * - `planned`: o item é o previsto (salário, conta fixa, parcela): confirmar o previsto.
 * - `settled`: já foi lançado à mão: não criar, só ligar o lançamento ao extrato.
 * - `possible`: parece o mesmo de outra importação: pular.
 */
export type ReconcileKind = 'planned' | 'settled' | 'possible';

export interface ReconcileMatch {
  id: string;
  kind: ReconcileKind;
}

/** Salário que cai antes, boleto pago alguns dias depois do vencimento. */
const PLANNED_DAYS = 10;
const SETTLED_DAYS = 2;
const ESTIMATED_TOLERANCE = 0.3;
const DEBT_TOLERANCE = 0.6;

const dayDistance = (a: ISODate, b: ISODate) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;

const NOISE_TOKENS = new Set([
  'pix',
  'transferencia',
  'enviada',
  'recebida',
  'pagamento',
  'pagto',
  'pgto',
  'compra',
  'debito',
  'credito',
  'banco',
  'ltda',
  'para',
  'pelo',
  'pela',
  'conta',
  'valor',
  'parcela',
  'mensal',
  'chave',
  'ted',
  'doc',
  'boleto',
  'fatura',
  'saque',
  'deposito',
  'outro',
  'outra',
  'servicos',
  'brasil',
  'efetuado',
  'efetuada',
  'recebido',
  'enviado',
  'nupay',
  'qrcode',
  'instituicao',
  'pagamentos',
  'comercio',
  'tecnologia',
  'eireli',
]);

const FINANCING_ENTRY_RE =
  /\b(juros\s+(de\s+)?obra|evolucao\s+(de\s+)?obra|prest(?:acao)?\s+hab(?:it(?:ac(?:ao)?)?)?|deb(?:ito)?\s+hab(?:it(?:ac(?:ao)?)?)?|habitac(?:ao)?|caixa\s+hab(?:it)?|financiamento(?:\s+imob)?|prest(?:acao)?\s+financ|parcela\s+financ|sfh|sfi|consorcio|emprestimo|amortizacao)\b/;
const SALARY_CANDIDATE_RE =
  /\b(salari[oa]?|adiantamento|decimo|13o|pro[\s-]?labore|remunerac(?:ao)?|holerite)\b/;
const INSURANCE_ENTRY_RE =
  /\b(protecao\s+patrimonial|mutualista|seguradora|seguro|apolice|assistencia\s+veicular)\b/;
const INSURANCE_CANDIDATE_RE = /\b(seguro|protecao|mutualista|apolice)\b/;

function tokenizeForMatch(text: string): string[] {
  return stripStatementBoilerplate(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !NOISE_TOKENS.has(t));
}

function hasStrongDescriptionMatch(entryDesc?: string, candDesc?: string, isDebt = false): boolean {
  if (!entryDesc || !candDesc) return false;
  const normEntry = normalizeText(entryDesc);
  const normCand = normalizeText(candDesc);
  if (isDebt && FINANCING_ENTRY_RE.test(normEntry)) return true;
  if (INSURANCE_ENTRY_RE.test(normEntry) && INSURANCE_CANDIDATE_RE.test(normCand)) return true;
  const tokensA = tokenizeForMatch(entryDesc);
  if (tokensA.length === 0) return false;
  const tokensB = tokenizeForMatch(candDesc);
  if (tokensB.length === 0) return false;
  return tokensA.some((a) => tokensB.some((b) => a === b || a.startsWith(b) || b.startsWith(a)));
}

/**
 * Conciliação conservadora do extrato com o que já existe na conta:
 * - Lançado à mão (`settled`): mesmo valor até 2 dias na mesma conta.
 * - Previsto em outra conta (`otherAccount`): exige descrição compatível (nunca casa só pelo valor).
 * - Previsto na mesma conta (`planned`): com descrição compatível, aceita ±10 dias (e variação
 *   para estimados/dívidas); portabilidade de salário sem match textual aceita ±4 dias (evita que
 *   um 13º no fim do mês case com o salário do mês seguinte); sem descrição compatível, NUNCA casa
 *   valor aproximado e só casa valor exato dentro de ±4 dias do vencimento.
 * Na fatura do cartão (`plannedDays = Infinity`), todos os itens já pertencem à mesma fatura.
 * @see RN 8 (Importação)
 */
export function reconcileStatement(
  entries: readonly ReconcileEntry[],
  existing: readonly ReconcileCandidate[],
  { plannedDays = PLANNED_DAYS, settledDays = SETTLED_DAYS } = {},
): (ReconcileMatch | null)[] {
  const used = new Set<string>();
  const isCardInvoiceMode = !Number.isFinite(plannedDays);

  return entries.map((entry) => {
    let best: { c: ReconcileCandidate; score: number } | null = null;
    for (const c of existing) {
      if (used.has(c.id) || Math.sign(c.amount) !== Math.sign(entry.amount)) continue;
      const days = dayDistance(c.date, entry.date);
      const exact = c.amount === entry.amount;
      const bothHaveDesc = Boolean(entry.description?.trim() && c.description?.trim());
      const strongDesc = hasStrongDescriptionMatch(
        entry.description,
        c.description,
        Boolean(c.isDebt),
      );
      const salaryPortabilityMatch =
        Boolean(entry.isSalaryPortability) &&
        !c.otherAccount &&
        Boolean(c.description && SALARY_CANDIDATE_RE.test(normalizeText(c.description))) &&
        days <= 4;
      const tolerance = c.isDebt ? DEBT_TOLERANCE : ESTIMATED_TOLERANCE;
      const withinTolerance =
        c.estimated &&
        Math.abs(Math.abs(entry.amount) - Math.abs(c.amount)) <= Math.abs(c.amount) * tolerance;

      let ok: boolean;
      if (c.status === 'settled') {
        const installmentNearMatch =
          isCardInvoiceMode &&
          Boolean(c.isInstallment) &&
          !c.imported &&
          Math.abs(Math.abs(entry.amount) - Math.abs(c.amount)) <=
            Math.max(20, Math.round(Math.abs(c.amount) * 0.02));
        ok =
          !c.otherAccount &&
          (installmentNearMatch
            ? true
            : exact &&
              (isCardInvoiceMode ? days <= 5 || !bothHaveDesc || strongDesc : days <= settledDays));
      } else if (c.otherAccount) {
        // Outra conta: NUNCA casa apenas pelo valor.
        ok = days <= plannedDays && strongDesc && (exact || withinTolerance);
      } else if (isCardInvoiceMode || !bothHaveDesc) {
        ok = days <= plannedDays && (exact || withinTolerance);
      } else if (strongDesc) {
        ok = days <= plannedDays && (exact || withinTolerance);
      } else if (salaryPortabilityMatch) {
        ok = exact || withinTolerance;
      } else {
        // Mesma conta sem descrição compatível: nunca casa valor estimado/aproximado,
        // e só aceita valor exato próximo do vencimento (±4 dias cobre fim de semana/feriado).
        ok = exact && days <= 4;
      }
      if (!ok) continue;
      const descBonus = strongDesc || salaryPortabilityMatch ? -25 : 0;
      const crossAccountPenalty = c.otherAccount ? 500 : 0;
      const score =
        (c.status === 'settled' ? 0 : 1000) +
        crossAccountPenalty +
        (exact ? 0 : 100) +
        descBonus +
        days;
      if (!best || score < best.score) best = { c, score };
    }
    if (!best) return null;
    used.add(best.c.id);
    const kind: ReconcileKind =
      best.c.status === 'planned' ? 'planned' : best.c.imported ? 'possible' : 'settled';
    return { id: best.c.id, kind };
  });
}

const UTILITY_BILL_WORDS =
  /\b(energia|luz|agua|esgoto|gas|internet|telefone|celular|vivo|claro|tim|oi|cemig|enel|copasa|sabesp|light|elektro|cpfl|celesc|coelba)\b/;

/**
 * Identifica pagamento de fatura de cartão no extrato:
 * - `card` (fatura do cartão): crédito positivo ("Pagamento recebido", "PGTO FATURA"),
 *   fica de fora porque o pagamento sai da conta.
 * - `account` (extrato de conta): débito negativo ("Pagamento de fatura", "PAG FAT CARTAO",
 *   "Pagamento de fatura do cartão", "PAGAMENTO FATURA"), entra com categoria técnica
 *   `invoice_payment` para não contar em dobro nos relatórios.
 */
export function isInvoicePaymentLine(
  description: string,
  amount: Cents,
  source: 'card' | 'account' = 'card',
): boolean {
  const text = normalizeText(description);
  if (source === 'card') {
    return (
      (amount > 0 && /\b(pagamento|pagto|pgto|pag)\b/.test(text)) ||
      /\b(pagamento|pagto|pgto|pag)\s+(de\s+|da\s+)?fatura\b/.test(text)
    );
  }
  if (amount >= 0 || UTILITY_BILL_WORDS.test(text)) return false;
  return (
    /\b(pagamento|pagto|pgto|pag)\s+(de\s+|da\s+)?fatura\b/.test(text) ||
    /\b(pagamento|pagto|pgto|pag)\s+(de\s+|da\s+)?fat\b.*\b(cartao|cred|credito|master|visa|elo)\b/.test(
      text,
    ) ||
    /\bfatura\b.*\b(cartao|credito|nubank|mercado pago|inter|itau|bradesco|santander|caixa|c6|xp|btg)\b/.test(
      text,
    ) ||
    /\b(cartao|credito)\b.*\bfatura\b/.test(text)
  );
}

export type GapCandidateKind =
  'planned' | 'extra_settled' | 'possible_duplicate' | 'before_initial';

export interface GapCandidate {
  id: string;
  kind: GapCandidateKind;
  date: ISODate;
  description: string;
  /** Valor absoluto em centavos (para exibição). */
  amount: Cents;
  /**
   * Efeito com sinal no saldo do app ao aplicar a correção (ex.: confirmar previsto
   * de despesa = −valor; excluir duplicado de despesa = +valor). Quando a soma dos
   * efeitos escolhidos iguala `gap` (`banco − app`), o saldo bate.
   */
  effect: Cents;
}

export interface GapExplanation {
  items: GapCandidate[];
  totalEffect: Cents;
}

const GAP_KIND_PRIORITY: Record<GapCandidateKind, number> = {
  planned: 0,
  possible_duplicate: 1,
  extra_settled: 2,
  before_initial: 3,
};

/**
 * Procura combinações de 1 a 3 lançamentos candidatos cuja soma dos efeitos fecha
 * exatamente `gap` (`saldoNoBanco - saldoNoApp`). Ordena preferindo menos itens e
 * causas mais prováveis (previsto não confirmado > duplicado > efetivado extra > antes do início).
 */
export function explainBalanceGap(
  gap: Cents,
  candidates: readonly GapCandidate[],
  { maxItems = 3, maxResults = 5, maxCandidates = 30 } = {},
): GapExplanation[] {
  if (gap === 0 || candidates.length === 0) return [];
  const valid = candidates.filter((c) => c.effect !== 0);
  if (valid.length === 0) return [];

  const results: { items: GapCandidate[]; score: number }[] = [];
  const seen = new Set<string>();
  const add = (items: GapCandidate[]) => {
    const key = items
      .map((i) => i.id)
      .sort()
      .join('|');
    if (seen.has(key)) return;
    seen.add(key);
    const kindScore = items.reduce((s, i) => s + GAP_KIND_PRIORITY[i.kind], 0);
    results.push({ items, score: items.length * 100 + kindScore });
  };

  // 1 item: busca exata sobre todos os candidatos.
  for (const c of valid) {
    if (c.effect === gap) add([c]);
  }

  // Para 2 e 3 itens, prioriza os candidatos mais relevantes e limita o conjunto.
  const pool = [...valid]
    .sort((a, b) => {
      const p = GAP_KIND_PRIORITY[a.kind] - GAP_KIND_PRIORITY[b.kind];
      if (p !== 0) return p;
      const d =
        Math.abs(Math.abs(a.effect) - Math.abs(gap)) - Math.abs(Math.abs(b.effect) - Math.abs(gap));
      if (d !== 0) return d;
      return b.date.localeCompare(a.date);
    })
    .slice(0, maxCandidates);

  if (maxItems >= 2) {
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i];
      if (!a) continue;
      for (let j = i + 1; j < pool.length; j++) {
        const b = pool[j];
        if (!b) continue;
        if (a.effect + b.effect === gap) add([a, b]);
      }
    }
  }

  if (maxItems >= 3 && results.length < maxResults) {
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i];
      if (!a) continue;
      for (let j = i + 1; j < pool.length; j++) {
        const b = pool[j];
        if (!b) continue;
        const need = gap - a.effect - b.effect;
        for (let k = j + 1; k < pool.length; k++) {
          const c = pool[k];
          if (!c) continue;
          if (c.effect === need) add([a, b, c]);
        }
      }
    }
  }

  results.sort((a, b) => a.score - b.score);
  return results.slice(0, maxResults).map((r) => ({ items: r.items, totalEffect: gap }));
}

export * from './classify';
