import { z } from 'zod';
import { aiImportSuggestionSchema } from './ai';
import { isoDateSchema, nameSchema } from './common';

/** Tamanho máximo do texto/base64 de um extrato ou print (4 MB). */
export const IMPORT_MAX_CHARS = 4_000_000;

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'mês no formato AAAA-MM');

/**
 * Destino da importação: extrato de **conta** (`accountId`) ou fatura de **cartão**
 * (`cardId` + `invoiceMonth`, o mês de vencimento da fatura).
 */
const importTarget = {
  accountId: z.uuid().optional(),
  cardId: z.uuid().optional(),
  invoiceMonth: yearMonth.optional(),
};
const oneTarget = (b: {
  accountId?: string | undefined;
  cardId?: string | undefined;
  invoiceMonth?: string | undefined;
}) => Boolean(b.accountId) !== Boolean(b.cardId) && (!b.cardId || Boolean(b.invoiceMonth));
const oneTargetMessage = {
  message: 'informe a conta ou o cartão com o mês da fatura',
  path: ['accountId'],
};

export const importPreviewBodySchema = z
  .object({
    ...importTarget,
    format: z.enum(['ofx', 'csv', 'pdf', 'image']),
    /** Conteúdo do arquivo como texto (ou base64 quando `format = 'pdf' | 'image'`). */
    content: z.string().min(1).max(IMPORT_MAX_CHARS),
    /** CSV em que a saída aparece como valor positivo (comum em fatura de cartão). */
    invert: z.boolean().default(false),
  })
  .refine(oneTarget, oneTargetMessage);
export type ImportPreviewBody = z.input<typeof importPreviewBodySchema>;

export const statementLineKindSchema = z.enum([
  'regular',
  'own_transfer',
  'invoice_payment',
  'reserve_move',
  'card_installment',
  'refund',
  'reimbursement',
  'loan_given',
  'loan_received',
  'third_party_transit',
  'fee',
  'debt_payment',
]);

export const importClassificationSchema = z.object({
  kind: statementLineKindSchema,
  confidence: z.number(),
  reason: z.string().nullable(),
  targetAccountId: z.uuid().nullable(),
  bankCode: z.string().nullable(),
  cardId: z.uuid().nullable(),
  installment: z
    .object({
      current: z.int(),
      total: z.int(),
      cleanDescription: z.string(),
    })
    .nullable(),
  reserveDirection: z.enum(['deposit', 'withdraw']).nullable(),
  debtId: z.uuid().nullable(),
  /** Fatura em aberto candidata para dar baixa (12.3). */
  invoiceCandidate: z
    .object({
      cardId: z.uuid(),
      cardName: z.string(),
      referenceMonth: z.string(),
      remaining: z.int(),
    })
    .nullable()
    .optional(),
  /** Parcelamento ativo do cartão cuja parcela k está deslocada em outra fatura (12.4). */
  shiftedPlan: z
    .object({
      planId: z.uuid(),
      planDescription: z.string(),
      fromMonth: z.string(),
      number: z.int(),
    })
    .nullable()
    .optional(),
});
export type ImportClassification = z.infer<typeof importClassificationSchema>;

export const importRowSchema = z.object({
  date: isoDateSchema,
  type: z.enum(['income', 'expense']),
  /** Valor positivo; o tipo dá o sentido. */
  amount: z.int().positive(),
  description: z.string(),
  importKey: z.string(),
  /** `exact`: já importado; `possible`: valor igual por perto (talvez lançado à mão). */
  duplicate: z.enum(['exact', 'possible']).nullable(),
  /** Categoria sugerida por uma regra ou pelo histórico (`pg_trgm`). */
  categoryId: z.uuid().nullable(),
  /** Sugestão de categoria vinda de lançamentos parecidos no histórico (12.7). */
  historySuggestion: z
    .object({
      categoryId: z.uuid(),
      categoryName: z.string(),
      matchedDescription: z.string(),
      similarity: z.number(),
      matchCount: z.int(),
      /** True quando 3 ou mais lançamentos parecidos já usam essa categoria (oferece criar regra). */
      suggestRule: z.boolean(),
    })
    .nullable()
    .optional(),
  beforeInitialDate: z.boolean(),
  /**
   * Pagamento de fatura de cartão: na importação de fatura fica de fora (já sai da conta);
   * na importação de conta entra marcado com a categoria técnica `invoice_payment`.
   */
  invoicePayment: z.boolean(),
  /** Classificação automática (sem IA) com motivo e pistas (12.1). */
  classification: importClassificationSchema.optional(),
  /**
   * Lançamento da conta que é este item: `planned` = previsto a confirmar (salário, conta
   * fixa, parcela); `settled` = lançado à mão (só liga ao extrato, não cria outro).
   */
  match: z
    .object({
      id: z.uuid(),
      kind: z.enum(['planned', 'settled']),
      description: z.string(),
      date: isoDateSchema,
      amount: z.int(),
      /** Nome da outra conta quando o previsto estava cadastrado em conta diferente (ex.: Nubank → Caixa). */
      accountName: z.string().nullable().optional(),
    })
    .nullable(),
});
export type ImportRow = z.infer<typeof importRowSchema>;

export const gapCandidateKindSchema = z.enum([
  'planned',
  'extra_settled',
  'possible_duplicate',
  'before_initial',
]);

export const gapCandidateSchema = z.object({
  id: z.string(),
  kind: gapCandidateKindSchema,
  date: isoDateSchema,
  description: z.string(),
  amount: z.int(),
  effect: z.int(),
});
export type GapCandidateDto = z.infer<typeof gapCandidateSchema>;

export const gapExplanationSchema = z.object({
  items: z.array(gapCandidateSchema),
  totalEffect: z.int(),
});
export type GapExplanationDto = z.infer<typeof gapExplanationSchema>;

export const balanceCheckSchema = z.object({
  bankBalance: z.int(),
  date: isoDateSchema,
  source: z.enum(['ofx', 'manual']),
  appBalance: z.int(),
  projectedAppBalance: z.int(),
  /** Diferença `bankBalance - projectedAppBalance` (ou `bankBalance - appBalance`). */
  gap: z.int(),
  explanations: z.array(gapExplanationSchema),
  /** True quando o saldo bateu e foi gravado em `accounts.last_reconciled_at`. */
  reconciled: z.boolean().optional(),
});
export type BalanceCheck = z.infer<typeof balanceCheckSchema>;

export const balanceCheckBodySchema = z.object({
  accountId: z.uuid(),
  bankBalance: z.int(),
  date: isoDateSchema.optional(),
  markReconciled: z.boolean().default(true),
});
export type BalanceCheckBody = z.input<typeof balanceCheckBodySchema>;

export const importPreviewSchema = z.object({
  rows: z.array(importRowSchema),
  counts: z.object({
    total: z.int(),
    exact: z.int(),
    possible: z.int(),
    ready: z.int(),
    /** Itens que confirmam um previsto ou ligam um lançamento já feito. */
    matched: z.int(),
  }),
  /** Conferência com `<LEDGERBAL>` do OFX (quando presente em extrato de conta). */
  balanceCheck: balanceCheckSchema.nullable().optional(),
  /** Lote assíncrono de sugestões da IA local (Fase 15.4), quando ativada. */
  aiBatchId: z.uuid().nullable().optional(),
});
export type ImportPreview = z.infer<typeof importPreviewSchema>;

export const aiImportBatchResponseSchema = z.object({
  id: z.uuid(),
  status: z.enum(['pending', 'done', 'failed']),
  suggestions: z.array(aiImportSuggestionSchema),
});
export type AiImportBatchResponse = z.infer<typeof aiImportBatchResponseSchema>;

export const importCommitBodySchema = z
  .object({
    ...importTarget,
    items: z
      .array(
        z.object({
          date: isoDateSchema,
          type: z.enum(['income', 'expense']),
          amount: z.int().positive(),
          description: z.string().trim().min(1).max(300),
          importKey: z.string().min(1).max(300),
          categoryId: z.uuid().nullish(),
          /** Cria uma regra com o trecho da descrição para a categoria escolhida. */
          saveRule: z.boolean().default(false),
          /** Lançamento existente que é este item (ver `match` na prévia): não cria outro. */
          matchId: z.uuid().nullish(),
          /** Conta destino/origem quando a linha entra como transferência entre contas próprias (12.2). */
          transferAccountId: z.uuid().nullish(),
          /** Fatura a dar baixa quando a linha é pagamento de fatura na conta (12.3). */
          invoicePaymentTarget: z
            .object({
              cardId: z.uuid(),
              referenceMonth: yearMonth,
            })
            .nullish(),
          /** Fatura de cartão: criar parcelamento k..N ancorado nesta fatura (12.4). */
          installmentPlan: z
            .object({
              description: nameSchema,
              current: z.int().min(1).max(420),
              total: z.int().min(2).max(420),
            })
            .refine((p) => p.current <= p.total, {
              message: 'parcela atual maior que o total',
            })
            .nullish(),
          /** Fatura de cartão: corrigir posição de um parcelamento existente para esta fatura (12.4). */
          replanPlan: z
            .object({
              planId: z.uuid(),
              number: z.int().min(1).max(420),
            })
            .nullish(),
          /** Classificação especial confirmada pelo usuário na importação (Fase 15.3). */
          specialAction: z
            .object({
              kind: z.enum(['reimbursement', 'third_party', 'loan_given', 'loan_received']),
              reimbursesTransactionId: z.uuid().nullish(),
              /** Vincula o reembolso a uma despesa que está sendo importada neste mesmo extrato. */
              reimbursesImportKey: z.string().min(1).max(300).nullish(),
              linkedTransactionId: z.uuid().nullish(),
              contactId: z.uuid().nullish(),
            })
            .nullish(),
        }),
      )
      .min(1)
      .max(2000),
    /**
     * Conta: importar também os itens de antes do início da conta. O início recua para o
     * item mais antigo e o saldo inicial é recalculado para o saldo de hoje não mudar.
     */
    extendStart: z.boolean().default(false),
    /**
     * Conta de destino/origem em transferências: se a transferência for anterior à data inicial
     * da contraparte (ex.: caixinha recém-criada), recua a data inicial dela.
     */
    extendCounterpartStart: z.boolean().default(false),
    /** Saldo do extrato (ex.: `<LEDGERBAL>` do OFX) para conferência pós-importação (12.5). */
    statementBalance: z
      .object({
        amount: z.int(),
        date: isoDateSchema,
      })
      .nullish(),
  })
  .refine(oneTarget, oneTargetMessage);

export type ImportCommitBody = z.input<typeof importCommitBodySchema>;

export const importResultSchema = z.object({
  created: z.int(),
  /** Previstos confirmados pelo extrato. */
  confirmed: z.int(),
  /** Lançamentos feitos à mão ligados ao extrato (não duplicados). */
  linked: z.int(),
  skipped: z.int(),
  rulesCreated: z.int(),
  /** Novo início da conta, quando `extendStart` recuou a data. */
  newInitialDate: isoDateSchema.nullable(),
  /** Conferência de saldo pós-commit quando `statementBalance` foi enviado. */
  balanceCheck: balanceCheckSchema.nullable().optional(),
});
export type ImportResult = z.infer<typeof importResultSchema>;

export const categoryRuleBodySchema = z.object({
  pattern: z.string().trim().min(2).max(80),
  categoryId: z.uuid(),
});
export type CategoryRuleBody = z.infer<typeof categoryRuleBodySchema>;

export const categoryRuleSchema = z.object({
  id: z.uuid(),
  pattern: z.string(),
  categoryId: z.uuid(),
  categoryName: z.string(),
});
export type CategoryRule = z.infer<typeof categoryRuleSchema>;
