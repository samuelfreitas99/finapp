import { addDays, type ISODate, type YearMonth } from '../dates';
import type { Cents } from '../money';
import { isInvoicePaymentLine, normalizeText } from './index';

/**
 * Classificador determinístico (sem IA) de linhas de extrato bancário e fatura de cartão.
 * @see docs/plano-fase-11.md › 12.1
 */
export type StatementLineKind =
  | 'regular'
  | 'own_transfer'
  | 'invoice_payment'
  | 'reserve_move'
  | 'card_installment'
  | 'refund'
  | 'reimbursement'
  | 'loan_given'
  | 'loan_received'
  | 'third_party_transit'
  | 'fee'
  | 'debt_payment';

export interface BrazilianBank {
  code: string;
  name: string;
  aliases: readonly string[];
}

/** Bancos brasileiros mais comuns (código COMPE de 3-4 dígitos e apelidos usados em extratos). */
export const BRAZILIAN_BANKS: readonly BrazilianBank[] = [
  { code: '0260', name: 'Nubank', aliases: ['nubank', 'nu pagamentos', 'nu financeira'] },
  { code: '0323', name: 'Mercado Pago', aliases: ['mercado pago', 'mercadopago'] },
  { code: '0290', name: 'PagBank', aliases: ['pagbank', 'pagseguro'] },
  { code: '0077', name: 'Inter', aliases: ['banco inter', 'intermedium', 'inter s a'] },
  { code: '0104', name: 'Caixa', aliases: ['caixa economica', 'cef', 'caixa tem'] },
  { code: '0341', name: 'Itaú', aliases: ['itau', 'unibanco'] },
  { code: '0237', name: 'Bradesco', aliases: ['bradesco'] },
  { code: '0001', name: 'Banco do Brasil', aliases: ['banco do brasil', 'bco do brasil'] },
  { code: '0033', name: 'Santander', aliases: ['santander'] },
  { code: '0336', name: 'C6 Bank', aliases: ['c6 bank', 'banco c6'] },
  { code: '0208', name: 'BTG Pactual', aliases: ['btg pactual', 'btg'] },
  { code: '0348', name: 'XP', aliases: ['banco xp', 'xp investimentos'] },
  { code: '0380', name: 'PicPay', aliases: ['picpay'] },
  { code: '0197', name: 'Stone', aliases: ['stone'] },
  { code: '0389', name: 'Mercantil', aliases: ['mercantil do brasil', 'bco mercantil'] },
  { code: '0748', name: 'Sicredi', aliases: ['sicredi'] },
  { code: '0756', name: 'Sicoob', aliases: ['sicoob'] },
  { code: '0403', name: 'Cora', aliases: ['cora'] },
];

export interface ClassifyAccountHint {
  id: string;
  name: string;
  bankCode?: string | null;
  accountHint?: string | null;
}

export interface ClassifyContext {
  source: 'account' | 'card';
  /** Conta sendo importada (nunca sugerida como destino dela mesma). */
  sourceAccountId?: string | null;
  /** Nomes completos ou variações do próprio usuário. */
  selfNames?: readonly string[];
  /** Trechos de CPF (ex.: "123.456" ou "123456"). */
  cpfFragments?: readonly string[];
  /** Contas cadastradas no espaço (para identificar banco/conta de destino). */
  accounts?: readonly ClassifyAccountHint[];
  /** Cartões cadastrados no espaço (para sugerir a qual cartão pertence o pagamento). */
  cards?: readonly { id: string; name: string }[];
  /** Dívidas ativas do espaço (para sugerir pagamento de dívida). */
  debts?: readonly { id: string; name: string; institution?: string | null }[];
}

export interface DetectedInstallment {
  current: number;
  total: number;
  cleanDescription: string;
}

export interface StatementLineHints {
  targetAccountId?: string;
  bankCode?: string;
  cardId?: string;
  installment?: DetectedInstallment;
  reserveDirection?: 'deposit' | 'withdraw';
  debtId?: string;
}

export interface StatementClassification {
  kind: StatementLineKind;
  /** Confiança entre 0 e 1. */
  confidence: number;
  /** Explicação curta em português para exibir na tela. */
  reason: string | null;
  hints: StatementLineHints;
}

const onlyDigits = (s: string) => s.replace(/\D/g, '');
const padBankCode = (code: string) => {
  const d = onlyDigits(code);
  return d ? d.padStart(4, '0') : '';
};
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Extrai trechos de CPF presentes na descrição (mascarados `•••.123.456-••` ou completos),
 * ignorando CNPJs (`XX.XXX.XXX/XXXX-XX`).
 */
export function extractCpfFragments(description: string): string[] {
  const found: string[] = [];
  const maskedRe = /[•*]{3}\.?(\d{3})\.?(\d{3})-?[•*]{2}/g;
  let m: RegExpExecArray | null;
  while ((m = maskedRe.exec(description)) !== null) {
    found.push(`${m[1]}${m[2]}`);
  }
  const fullRe = /(?<![/\d])(\d{3})\.?(\d{3})\.?(\d{3})-?(\d{2})(?![/\d])/g;
  while ((m = fullRe.exec(description)) !== null) {
    // Evita confundir dígitos de agência/conta longos sem pontuação com CPF.
    const raw = m[0];
    if (!/[.-]/.test(raw) && raw.length !== 11) continue;
    found.push(`${m[2]}${m[3]}`);
  }
  return [...new Set(found)];
}

/**
 * Casa o nome do próprio titular de forma conservadora:
 * - Entradas multi-palavra (ex.: "Fulano Freitas Silva"): bastam para match forte.
 * - Entradas de palavra única (ex.: ["Fulano", "Freitas", "Abreu"]): exige ao menos 2 tokens
 *   distintos quando houver ≥ 2 palavras cadastradas; se só houver 1 palavra, devolve
 *   `strong: false` (exigindo CPF ou dica de conta para confirmar).
 */
function matchSelfName(
  normDesc: string,
  selfNames: readonly string[],
): { matched: string; strong: boolean } | undefined {
  const entries = selfNames
    .map((raw) => ({ raw: raw.trim(), norm: normalizeText(raw) }))
    .filter((e) => e.norm.length >= 3);

  const multiWord = entries.filter((e) => e.norm.includes(' ') && e.norm.length >= 5);
  for (const e of multiWord) {
    if (normDesc.includes(e.norm)) return { matched: e.raw, strong: true };
  }

  const singleWordMap = new Map<string, { raw: string; norm: string }>();
  for (const e of entries) {
    if (!e.norm.includes(' ') && !singleWordMap.has(e.norm)) {
      singleWordMap.set(e.norm, e);
    }
  }
  const singleWords = [...singleWordMap.values()];
  if (singleWords.length === 0) return undefined;

  const matchedSingles = singleWords.filter((e) =>
    new RegExp(`(?:^|\\W)${escapeRegExp(e.norm)}(?:$|\\W)`).test(normDesc),
  );
  if (singleWords.length >= 2) {
    if (matchedSingles.length >= 2) {
      return { matched: matchedSingles.map((e) => e.raw).join(' '), strong: true };
    }
    return undefined;
  }
  if (matchedSingles[0]) {
    return { matched: matchedSingles[0].raw, strong: false };
  }
  return undefined;
}

/**
 * Extrai indicação de parcelamento na descrição da fatura ("Parcela 5/6", "PARC 05/06",
 * "(5/6)", "5/6" no fim). Retorna `null` se não houver padrão válido.
 */
export function parseCardInstallment(description: string): DetectedInstallment | null {
  const trimmed = description.trim();
  // 1) Explícito: "- Parcela 5/6", "Parcela 05/06", "PARC. 5/6", "Parc 5 de 6"
  const explicit =
    /(?:^|[\s\-–—(])(?:parcela|parc\.?)\s*(\d{1,3})\s*(?:\/|de)\s*(\d{1,3})\)?\s*$/i.exec(trimmed);
  if (explicit) {
    const current = Number(explicit[1]);
    const total = Number(explicit[2]);
    if (current >= 1 && total >= 2 && current <= total && total <= 420) {
      const cleanDescription =
        trimmed
          .slice(0, explicit.index)
          .replace(/[\s\-–—/]+$/, '')
          .trim() || trimmed;
      return { current, total, cleanDescription };
    }
  }
  // 2) Entre parênteses ou no fim da descrição: "LOJA (5/6)" ou "LOJA 05/06" (até 48x para evitar datas).
  const trailing = /(?:^|\s)\(?(\d{1,2})\/(\d{1,2})\)?\s*$/.exec(trimmed);
  if (trailing) {
    const before = trimmed.slice(0, trailing.index).trim();
    // Evita confundir datas como "Compra em 05/10" ou "05/10/2026".
    if (!/\b(em|dia|ref|venc)\s*$/i.test(before)) {
      const current = Number(trailing[1]);
      const total = Number(trailing[2]);
      if (current >= 1 && total >= 2 && current <= total && total <= 48 && before.length >= 2) {
        const cleanDescription = before.replace(/[\s\-–—]+$/, '').trim() || trimmed;
        return { current, total, cleanDescription };
      }
    }
  }
  return null;
}

/** Detecta código COMPE do banco na descrição: "(0290)" ou apelido conhecido ("PAGSEGURO"). */
export function detectBankCode(description: string): string | undefined {
  const inParens = /\((\d{3,4})\)/.exec(description);
  if (inParens?.[1]) return padBankCode(inParens[1]);
  const norm = normalizeText(description);
  for (const bank of BRAZILIAN_BANKS) {
    for (const alias of bank.aliases) {
      if (norm.includes(alias)) return bank.code;
    }
  }
  return undefined;
}

function matchCardByName(
  normDesc: string,
  cards: readonly { id: string; name: string }[],
): { id: string; name: string } | undefined {
  let best: { id: string; name: string; score: number } | undefined;
  for (const c of cards) {
    const cname = normalizeText(c.name);
    if (cname.length >= 3 && normDesc.includes(cname)) {
      if (!best || cname.length > best.score) best = { ...c, score: cname.length };
      continue;
    }
    const bank = BRAZILIAN_BANKS.find((b) => b.aliases.some((a) => cname.includes(a)));
    if (bank && bank.aliases.some((a) => normDesc.includes(a))) {
      if (!best || bank.name.length > best.score) best = { ...c, score: bank.name.length };
    }
  }
  return best;
}

function matchTargetAccount(
  description: string,
  normDesc: string,
  bankCode: string | undefined,
  accounts: readonly ClassifyAccountHint[],
  sourceAccountId?: string | null,
): { account: ClassifyAccountHint; matchedByHint: boolean } | undefined {
  const others = accounts.filter((a) => a.id !== sourceAccountId);
  const descDigits = onlyDigits(description);

  // 1) Número/trecho da conta cadastrado (mais forte).
  for (const a of others) {
    const hintDigits = a.accountHint ? onlyDigits(a.accountHint) : '';
    if (hintDigits.length >= 4 && descDigits.includes(hintDigits)) {
      return { account: a, matchedByHint: true };
    }
  }
  // 2) Código do banco cadastrado.
  if (bankCode) {
    const padded = padBankCode(bankCode);
    const byCode = others.filter((a) => a.bankCode && padBankCode(a.bankCode) === padded);
    if (byCode.length === 1 && byCode[0]) {
      return { account: byCode[0], matchedByHint: false };
    }
  }
  // 3) Nome da conta aparece na descrição (ex.: "Mercado Pago", "Caixa").
  const byName = others
    .filter((a) => {
      const n = normalizeText(a.name);
      return n.length >= 4 && normDesc.includes(n);
    })
    .sort((a, b) => b.name.length - a.name.length);
  if (byName[0]) return { account: byName[0], matchedByHint: false };
  return undefined;
}

const RESERVE_RE =
  /\b(aplicacao\s+(rdb|cdb|lci|lca|fundo|poupanca|automatica)|resgate\s+(rdb|cdb|lci|lca|fundo|poupanca|automatico|de\s+reserva)|dinheiro\s+(guardado|resgatado|reservado)|guardar\s+(dinheiro|na\s+reserva)|resgatar\s+dinheiro|transferencia.*(cofrinho|caixinha|reserva)|cofrinho|caixinha|reserva(s)?|poupanca\s+integrada|rdb\s+(aplicacao|resgate))\b/;
const REFUND_RE = /\b(estorno|cashback)\b/;
const REIMBURSEMENT_RE =
  /\b(reembolso|ressarcimento|devolucao\s+(de\s+)?compra|racha|parte\s+d[aoe])\b/;
const LOAN_RE = /\b(emprestimo|emprestei|emprestado|devolucao\s+(de\s+)?emprestimo)\b/;
const THIRD_PARTY_RE =
  /\b(pagar\s+conta\s+d[aoe]|conta\s+d[aoe]\s+(mae|pai|irmao|irma|amigo|amiga|terceir|sogr|tio|tia|namorad|espos)|dinheiro\s+de\s+terceir|repasse\s+d[aoe])\b/;
const FEE_RE =
  /\b(iof|juros\s+(de\s+mora|rotativo|atraso)|multa\s+por\s+atraso|anuidade|tarifa\s+bancaria|tarifa\s+de|encargo|pacote\s+de\s+servicos)\b/;
const DEBT_RE =
  /\b(juros\s+(de\s+)?obra|evolucao\s+(de\s+)?obra|prest(acao)?\s+habit(ac|acao)?|deb(ito)?\s+habit|habitac(ao)?|caixa\s+habit|financiamento(\s+imob)?|prest(acao)?\s+financ|parcela\s+financ|sfh|sfi|consorcio|amortizacao)\b/;

/**
 * Classifica uma linha de extrato ou fatura sem usar IA, retornando o tipo, a confiança,
 * um motivo legível em português e pistas estruturadas (conta de destino, cartão, parcela...).
 */
export function classifyStatementLine(
  line: { description: string; amount: Cents },
  ctx: ClassifyContext,
): StatementClassification {
  const norm = normalizeText(line.description);

  if (ctx.source === 'card') {
    if (isInvoicePaymentLine(line.description, line.amount, 'card')) {
      return {
        kind: 'invoice_payment',
        confidence: 0.95,
        reason: 'Pagamento da fatura anterior (já sai da conta).',
        hints: {},
      };
    }
    const inst = parseCardInstallment(line.description);
    if (inst && line.amount < 0) {
      return {
        kind: 'card_installment',
        confidence: /parcela|parc/i.test(line.description) ? 0.95 : 0.8,
        reason: `Parcela ${inst.current} de ${inst.total} reconhecida na fatura.`,
        hints: { installment: inst },
      };
    }
    if (line.amount > 0) {
      return {
        kind: 'refund',
        confidence: REFUND_RE.test(norm) ? 0.95 : 0.75,
        reason: 'Estorno ou crédito na fatura.',
        hints: {},
      };
    }
    if (FEE_RE.test(norm)) {
      return {
        kind: 'fee',
        confidence: 0.9,
        reason: 'Encargo, IOF, juros ou anuidade do cartão.',
        hints: {},
      };
    }
    return { kind: 'regular', confidence: 1, reason: null, hints: {} };
  }

  // --- Extrato de conta ---
  if (isInvoicePaymentLine(line.description, line.amount, 'account')) {
    const matchedCard = matchCardByName(norm, ctx.cards ?? []);
    return {
      kind: 'invoice_payment',
      confidence: 0.95,
      reason: matchedCard
        ? `Reconhecido como pagamento de fatura (${matchedCard.name}).`
        : 'Reconhecido como pagamento de fatura de cartão.',
      hints: matchedCard ? { cardId: matchedCard.id } : {},
    };
  }

  if (RESERVE_RE.test(norm)) {
    const isWithdraw = line.amount > 0 || /\b(resgate|resgatado|resgatar)\b/.test(norm);
    return {
      kind: 'reserve_move',
      confidence: 0.9,
      reason: isWithdraw
        ? 'Resgate de reserva/caixinha na própria conta.'
        : 'Aplicação em reserva/caixinha na própria conta.',
      hints: { reserveDirection: isWithdraw ? 'withdraw' : 'deposit' },
    };
  }

  // Transferência entre contas do próprio usuário (Pix/TED/DOC para si mesmo).
  const bankCode = detectBankCode(line.description);
  const targetMatch = matchTargetAccount(
    line.description,
    norm,
    bankCode,
    ctx.accounts ?? [],
    ctx.sourceAccountId,
  );
  const nameMatch = matchSelfName(norm, ctx.selfNames ?? []);
  const descDigits = onlyDigits(line.description);
  const normCpfs = (ctx.cpfFragments ?? []).map((f) => onlyDigits(f)).filter((d) => d.length >= 6);
  const matchedCpf = normCpfs.find((d) => descDigits.includes(d));
  const extractedCpfs = extractCpfFragments(line.description);
  const hasConflictingCpf = normCpfs.length > 0 && extractedCpfs.length > 0 && !matchedCpf;

  if (
    !hasConflictingCpf &&
    (Boolean(matchedCpf) ||
      Boolean(targetMatch?.matchedByHint) ||
      Boolean(nameMatch?.strong) ||
      Boolean(nameMatch && targetMatch))
  ) {
    const hints: StatementLineHints = {
      ...(targetMatch ? { targetAccountId: targetMatch.account.id } : {}),
      ...(bankCode ? { bankCode } : {}),
    };
    if (line.amount > 0 && !targetMatch) {
      if (bankCode) {
        const bankName = BRAZILIAN_BANKS.find((b) => b.code === bankCode)?.name;
        return {
          kind: 'own_transfer',
          confidence: nameMatch && matchedCpf ? 0.92 : 0.85,
          reason: bankName
            ? `Mesmo titular, mas o banco de origem (${bankName}) não está cadastrado no app (pode ser portabilidade de salário ou conta externa).`
            : 'Mesmo titular, mas o banco de origem não está cadastrado no app (pode ser portabilidade de salário ou conta externa).',
          hints,
        };
      }
      return {
        kind: 'own_transfer',
        confidence: nameMatch && matchedCpf ? 0.95 : 0.88,
        reason:
          'Transferência recebida do mesmo titular (o extrato não informa o banco de origem — escolha de qual conta sua veio ou trate como receita).',
        hints,
      };
    }
    const reasons: string[] = [];
    if (nameMatch) reasons.push(`o nome ${nameMatch.matched} é o seu`);
    else if (matchedCpf) reasons.push('o trecho do CPF é o seu');
    if (targetMatch) reasons.push(`conta ${targetMatch.account.name}`);
    return {
      kind: 'own_transfer',
      confidence: nameMatch && matchedCpf ? 0.98 : targetMatch?.matchedByHint ? 0.95 : 0.9,
      reason: `Reconhecido como transferência entre suas contas: ${reasons.join(' · ')}.`,
      hints,
    };
  }

  if (line.amount > 0 && REIMBURSEMENT_RE.test(norm)) {
    return {
      kind: 'reimbursement',
      confidence: 0.72,
      reason: 'Possível reembolso de despesa (vincule à compra para abater o gasto líquido).',
      hints: {},
    };
  }

  if (line.amount > 0 && REFUND_RE.test(norm)) {
    return {
      kind: 'refund',
      confidence: 0.9,
      reason: 'Estorno recebido.',
      hints: {},
    };
  }

  if (THIRD_PARTY_RE.test(norm)) {
    return {
      kind: 'third_party_transit',
      confidence: 0.7,
      reason: 'Possível valor de terceiro em trânsito (não entra como renda nem despesa).',
      hints: {},
    };
  }

  if (LOAN_RE.test(norm) && !DEBT_RE.test(norm)) {
    return {
      kind: line.amount < 0 ? 'loan_given' : 'loan_received',
      confidence: 0.65,
      reason:
        line.amount < 0
          ? 'Possível empréstimo concedido ou devolução (não entra como despesa comum).'
          : 'Possível empréstimo recebido ou devolução (não entra como renda).',
      hints: {},
    };
  }

  if (line.amount < 0 && DEBT_RE.test(norm)) {
    const matchedDebt = (ctx.debts ?? []).find((d) => {
      const dn = normalizeText(d.name);
      const inst = d.institution ? normalizeText(d.institution) : '';
      return (dn.length >= 4 && norm.includes(dn)) || (inst.length >= 4 && norm.includes(inst));
    });
    return {
      kind: 'debt_payment',
      confidence: 0.85,
      reason: matchedDebt
        ? `Possível pagamento de dívida (${matchedDebt.name}).`
        : 'Possível pagamento de financiamento ou dívida.',
      hints: matchedDebt ? { debtId: matchedDebt.id } : {},
    };
  }

  if (line.amount < 0 && FEE_RE.test(norm)) {
    return {
      kind: 'fee',
      confidence: 0.85,
      reason: 'Tarifa, imposto ou encargo bancário.',
      hints: {},
    };
  }

  return { kind: 'regular', confidence: 1, reason: null, hints: {} };
}

export interface InvoiceCandidate {
  cardId: string;
  cardName: string;
  referenceMonth: YearMonth;
  dueDate: ISODate;
  remaining: Cents;
  samePaymentAccount?: boolean;
}

/**
 * Escolhe a fatura em aberto mais provável para um pagamento de fatura encontrado no
 * extrato da conta (12.3): faturas com restante > 0 vencendo até 10 dias depois da data;
 * prefere cartão casado por nome/banco, depois valor exato, depois a mais antiga.
 */
export function matchInvoiceCandidate(
  entry: { date: ISODate; amount: Cents; cardIdHint?: string | null },
  candidates: readonly InvoiceCandidate[],
): InvoiceCandidate | null {
  const absAmount = Math.abs(entry.amount);
  if (absAmount <= 0) return null;
  const maxDue = addDays(entry.date, 10);
  const eligible = candidates.filter((c) => c.remaining > 0 && c.dueDate <= maxDue);
  if (eligible.length === 0) return null;

  const score = (c: InvoiceCandidate) => {
    const cardPenalty = entry.cardIdHint
      ? c.cardId === entry.cardIdHint
        ? 0
        : 5000
      : c.samePaymentAccount
        ? 0
        : 200;
    const diffRatio =
      c.remaining === absAmount
        ? 0
        : Math.abs(absAmount - c.remaining) / Math.max(absAmount, c.remaining);
    const amountPenalty =
      c.remaining === absAmount
        ? 0
        : Math.round(diffRatio * 2000) + (absAmount > c.remaining ? 150 : 0);
    return cardPenalty + amountPenalty;
  };

  return (
    [...eligible].sort(
      (a, b) => score(a) - score(b) || a.referenceMonth.localeCompare(b.referenceMonth),
    )[0] ?? null
  );
}

export interface ActiveCardPlanLike {
  id: string;
  description: string;
  installments: number;
  entries: readonly {
    number: number;
    amount: Cents;
    invoiceMonth: YearMonth;
    anticipated?: boolean;
  }[];
}

export interface ShiftedPlanMatch {
  planId: string;
  planDescription: string;
  fromMonth: YearMonth;
  number: number;
}

/**
 * Procura um parcelamento ativo do cartão cuja parcela `current` está em **outra** fatura
 * (ex.: plano deslocado 1 mês no cadastro) para sugerir reposicionamento na importação (12.4).
 */
export function findShiftedInstallmentPlan(
  detected: { current: number; total: number; amount: Cents; cleanDescription: string },
  targetMonth: YearMonth,
  plans: readonly ActiveCardPlanLike[],
): ShiftedPlanMatch | null {
  const absAmount = Math.abs(detected.amount);
  const cleanTokens = normalizeText(detected.cleanDescription)
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const candidates = plans
    .filter((p) => p.installments === detected.total)
    .flatMap((p) => {
      const entry = p.entries.find((e) => e.number === detected.current && !e.anticipated);
      if (!entry || entry.invoiceMonth === targetMonth) return [];
      if (Math.abs(entry.amount - absAmount) > Math.max(10, Math.round(absAmount * 0.02)))
        return [];
      const planNorm = normalizeText(p.description);
      const tokenOverlap = cleanTokens.some((tok) => planNorm.includes(tok));
      return [{ plan: p, entry, tokenOverlap }];
    });

  if (candidates.length === 0) return null;
  const byName = candidates.filter((c) => c.tokenOverlap);
  // Se só existe um plano com o mesmo total de parcelas e mesmo valor no cartão, aceita mesmo
  // quando o nome da loja na fatura difere do apelido dado pelo usuário ("Compras" vs "MP *Loja").
  const winner =
    byName.length > 0 ? byName[0] : candidates.length === 1 ? candidates[0] : undefined;
  if (!winner) return null;
  return {
    planId: winner.plan.id,
    planDescription: winner.plan.description,
    fromMonth: winner.entry.invoiceMonth,
    number: detected.current,
  };
}
