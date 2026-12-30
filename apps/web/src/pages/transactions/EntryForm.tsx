import { addDays, addMonths, compareDates } from '@finapp/core';
import type { Account, Card, Category, Transaction } from '@finapp/shared';
import { ChevronDown, ChevronUp, Layers, Repeat, Zap } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { MoneyInput } from '../../components/MoneyInput';
import { SelectMenu } from '../../components/SelectMenu';
import { ApiError } from '../../lib/api';
import { categoryIcon } from '../../lib/category-icons';
import { sortByUsage } from '../../lib/category-usage';
import { monthLabel, today } from '../../lib/dates';
import { formatBRL, formatDate } from '../../lib/format';
import { useInstallmentPreview, useInvoices } from '../../lib/queries';
import { INVOICE_STATUS_LABEL } from '../cards/CardsPage';

export type EntryKind = 'expense' | 'income' | 'transfer';

export interface EntryState {
  kind: EntryKind;
  amount: number;
  categoryId: string | null;
  description: string;
  accountId: string;
  toAccountId: string;
  date: string;
  /** Já pago/recebido (efetivado). Data futura sempre vira previsto. */
  done: boolean;
  pix: boolean;
  pixCounterparty: string;
  notes: string;
  /** 1 = à vista; 2+ = parcelado (no cartão ou em carnê/boleto na conta). */
  installments: number;
  /** Carnê/boleto: vencimento da 1ª parcela (vazio = um mês depois da compra). */
  firstDueDate: string;
  /** Carnê/boleto: vencimento em fim de semana/feriado. */
  adjust: 'none' | 'previous' | 'next';
  /** Repetir todo mês (vira uma recorrência). */
  repeat?: boolean;
  /** Parcelado que já está sendo pago ("estou na parcela 4 de 10"). */
  ongoing?: boolean;
  /** Em andamento: a parcela que vem agora (ou usada como âncora). */
  currentInstallment?: number;
  /** Em andamento no cartão: mês da fatura (`YYYY-MM`) onde entra `currentInstallment` (ADR-022). */
  anchorInvoiceMonth?: string;
  /** Em andamento: o valor digitado é o de cada parcela (padrão) ou o total. */
  amountIs?: 'total' | 'installment';
  /** Natureza especial (reembolso ou dinheiro de terceiro em trânsito, Fase 15.3). */
  specialKind?: 'reimbursement' | 'third_party' | null;
  /** Despesa original abatida quando `specialKind = 'reimbursement'` (Fase 17.2). */
  reimbursesTransactionId?: string | null;
}

/**
 * Corpo do parcelamento (prévia e criação). Em andamento, gera só da parcela atual em
 * diante; no cartão usa a fatura âncora explícita (ADR-022); no carnê, o vencimento
 * informado é o dessa parcela e o da 1ª é calculado.
 * @see RN 5.3
 */
export function planBody(s: EntryState, cardId: string | null) {
  const start = s.ongoing ? Math.min(Math.max(1, s.currentInstallment ?? 1), s.installments) : 1;
  const value =
    s.ongoing && (s.amountIs ?? 'installment') === 'installment'
      ? { installmentAmount: s.amount }
      : { totalAmount: s.amount };
  const firstDueDate = start > 1 ? addMonths(s.firstDueDate, -(start - 1)) : s.firstDueDate;
  // Em andamento, a data do formulário é a da parcela atual: a compra foi start−1 meses antes.
  const firstDate = start > 1 ? addMonths(s.date, -(start - 1)) : s.date;
  return {
    ...(cardId
      ? {
          cardId,
          ...(s.ongoing && s.anchorInvoiceMonth
            ? { anchorInvoiceMonth: s.anchorInvoiceMonth }
            : {}),
        }
      : { accountId: s.accountId, firstDueDate, adjust: s.adjust }),
    ...value,
    installments: s.installments,
    firstDate,
    startInstallment: start,
  };
}

export const CARD_PREFIX = 'card:';
export const isCardTarget = (value: string) => value.startsWith(CARD_PREFIX);

const KIND_LABEL: Record<EntryKind, string> = {
  expense: 'Despesa',
  income: 'Receita',
  transfer: 'Transferência',
};

const DONE_LABEL: Record<EntryKind, string> = {
  expense: 'Já paguei',
  income: 'Já recebi',
  transfer: 'Já transferi',
};

const VISIBLE_CATEGORIES = 7;

export function isFuture(date: string) {
  return compareDates(date, today()) > 0;
}

export function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : 'Algo deu errado. Tente de novo.';
}

/**
 * Formulário do "+" (e da edição): tipo, valor grande, categoria em grade, conta,
 * data com atalhos. `lockKind` impede trocar o tipo (edição).
 */
export function EntryForm({
  initial,
  accounts,
  cards = [],
  categories,
  recentExpenses = [],
  lockKind = false,
  transferAccountsLocked = false,
  pending,
  error,
  submitLabel,
  onSubmit,
}: {
  initial: EntryState;
  accounts: Account[];
  cards?: Card[];
  categories: Category[];
  recentExpenses?: Transaction[];
  lockKind?: boolean;
  transferAccountsLocked?: boolean;
  pending: boolean;
  error: unknown;
  submitLabel?: string;
  onSubmit: (state: EntryState) => void;
}) {
  const [form, setForm] = useState(initial);
  const [allCategories, setAllCategories] = useState(false);
  const [otherDate, setOtherDate] = useState(
    initial.date !== today() && initial.date !== addDays(today(), -1),
  );
  const set = <K extends keyof EntryState>(key: K, value: EntryState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const [ordered] = useState(() => sortByUsage(categories));
  const kindCategories = ordered.filter(
    (c) => !c.isSystem && !c.archived && c.kind === (form.kind === 'income' ? 'income' : 'expense'),
  );
  const selectedIndex = kindCategories.findIndex((c) => c.id === form.categoryId);
  const shownCategories =
    allCategories || selectedIndex >= VISIBLE_CATEGORIES
      ? kindCategories
      : kindCategories.slice(0, VISIBLE_CATEGORIES);
  const future = isFuture(form.date);
  const isTransfer = form.kind === 'transfer';
  const onCard = !isTransfer && isCardTarget(form.accountId);
  const cardId = onCard ? form.accountId.slice(CARD_PREFIX.length) : null;
  const splitting = !isTransfer && form.kind === 'expense' && form.installments > 1;
  const firstDueDate = form.firstDueDate || addMonths(form.date, 1);
  const ongoing = splitting && Boolean(form.ongoing);
  const current = Math.min(form.currentInstallment ?? 2, form.installments);
  const amountIs = form.amountIs ?? 'installment';
  const selectedCard = cardId ? cards.find((c) => c.id === cardId) : undefined;
  const cardInvoices = useInvoices(ongoing && cardId ? cardId : undefined);
  const anchorInvoiceMonth =
    ongoing && cardId
      ? (form.anchorInvoiceMonth ?? selectedCard?.currentInvoice.referenceMonth ?? '')
      : undefined;
  const invoiceOptions = [...(cardInvoices.data?.items ?? [])].reverse();
  const preview = useInstallmentPreview(
    splitting && form.amount > 0 && form.accountId
      ? {
          description: 'prévia',
          ...planBody(
            { ...form, firstDueDate, ...(anchorInvoiceMonth ? { anchorInvoiceMonth } : {}) },
            cardId,
          ),
        }
      : null,
  );
  const previewItems = preview.data?.items ?? [];
  const sameAccounts = isTransfer && !transferAccountsLocked && form.accountId === form.toAccountId;
  const ready =
    form.amount > 0 &&
    form.accountId &&
    (!isTransfer || transferAccountsLocked || (form.toAccountId && !sameAccounts));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    onSubmit({
      ...form,
      firstDueDate,
      ...(anchorInvoiceMonth ? { anchorInvoiceMonth } : {}),
      done: onCard ? !future : form.done && !future,
    });
  };

  const accountMenuOptions = accounts.map((a) => ({ value: a.id, label: a.name }));
  const targetMenuOptions =
    cards.length > 0 && !isTransfer
      ? [
          ...accounts.map((a) => ({ value: a.id, label: a.name, group: 'Contas' })),
          ...cards.map((c) => ({
            value: `${CARD_PREFIX}${c.id}`,
            label: c.name,
            group: 'Cartões',
          })),
        ]
      : accountMenuOptions;

  return (
    <form className="entry" onSubmit={submit} noValidate>
      {!lockKind && (
        <div className="segmented" role="group" aria-label="Tipo de lançamento">
          {(['expense', 'income', 'transfer'] as const).map((k) => (
            <button
              key={k}
              type="button"
              aria-pressed={form.kind === k}
              className={`segmented--${k}`}
              onClick={() => setForm((f) => ({ ...f, kind: k, categoryId: null }))}
            >
              {KIND_LABEL[k]}
            </button>
          ))}
        </div>
      )}

      <div className="entry__amount">
        <label htmlFor="amount" className="muted">
          Valor
        </label>
        <MoneyInput
          id="amount"
          value={form.amount}
          onChange={(v) => set('amount', v)}
          large
          autoFocus
        />
      </div>

      {error ? (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      ) : null}

      {!isTransfer && (
        <div className="entry__quick">
          {!onCard && !splitting && (
            <button
              type="button"
              className="chip"
              aria-pressed={form.pix}
              onClick={() => set('pix', !form.pix)}
            >
              <Zap size={16} aria-hidden="true" />
              Pix
            </button>
          )}
          {!lockKind && !splitting && (
            <button
              type="button"
              className="chip"
              aria-pressed={Boolean(form.repeat)}
              onClick={() => set('repeat', !form.repeat)}
            >
              <Repeat size={16} aria-hidden="true" />
              Repetir
            </button>
          )}
          {form.kind === 'expense' && !lockKind && !form.repeat && (
            <button
              type="button"
              className="chip"
              aria-pressed={form.installments > 1}
              onClick={() =>
                setForm((f) => ({ ...f, installments: f.installments > 1 ? 1 : 2, pix: false }))
              }
            >
              <Layers size={16} aria-hidden="true" />
              Parcelar
            </button>
          )}
        </div>
      )}

      {form.repeat && !splitting && !isTransfer && (
        <p className="alert" aria-live="polite">
          Repete todo mês no dia {Number(form.date.slice(8, 10))}, a partir de{' '}
          {formatDate(form.date)}. Dá para mudar a regra ou encerrar em Fixas.
        </p>
      )}

      {splitting && (
        <div className="split card card--pad">
          <div className="segmented" role="group" aria-label="Situação do parcelamento">
            <button type="button" aria-pressed={!ongoing} onClick={() => set('ongoing', false)}>
              Compra nova
            </button>
            <button
              type="button"
              aria-pressed={ongoing}
              onClick={() =>
                setForm((f) => ({
                  ...f,
                  ongoing: true,
                  currentInstallment: f.currentInstallment ?? 2,
                  amountIs: f.amountIs ?? 'installment',
                }))
              }
            >
              Já estou pagando
            </button>
          </div>
          {ongoing && (
            <div className="segmented" role="group" aria-label="O valor digitado é">
              <button
                type="button"
                aria-pressed={amountIs === 'installment'}
                onClick={() => set('amountIs', 'installment')}
              >
                Valor é de cada parcela
              </button>
              <button
                type="button"
                aria-pressed={amountIs === 'total'}
                onClick={() => set('amountIs', 'total')}
              >
                Valor é o total
              </button>
            </div>
          )}
          <div className="field-row">
            <div className="field">
              <label htmlFor="installments">{ongoing ? 'Parcelas no total' : 'Parcelas'}</label>
              <SelectMenu
                id="installments"
                ariaLabel={ongoing ? 'Parcelas no total' : 'Parcelas'}
                value={String(form.installments)}
                onChange={(val) => set('installments', Number(val))}
                options={Array.from({ length: 47 }, (_, i) => i + 2).map((n) => ({
                  value: String(n),
                  label:
                    ongoing && amountIs === 'installment'
                      ? `${n}x`
                      : `${n}x ${form.amount > 0 ? `de ${formatBRL(Math.floor(form.amount / n))}` : ''}`.trim(),
                }))}
              />
            </div>
            {ongoing && (
              <div className="field">
                <label htmlFor="currentInstallment">
                  {onCard ? 'Qual parcela?' : 'Próxima parcela a pagar'}
                </label>
                <SelectMenu
                  id="currentInstallment"
                  ariaLabel={onCard ? 'Qual parcela?' : 'Próxima parcela a pagar'}
                  value={String(current)}
                  onChange={(val) => set('currentInstallment', Number(val))}
                  options={Array.from({ length: form.installments }, (_, i) => i + 1).map((n) => ({
                    value: String(n),
                    label: `${n}ª de ${form.installments}`,
                  }))}
                />
              </div>
            )}
          </div>
          {ongoing && onCard && (
            <div className="field">
              <label htmlFor="anchorInvoiceMonth">Em qual fatura vem a {current}ª parcela?</label>
              <SelectMenu
                id="anchorInvoiceMonth"
                ariaLabel={`Em qual fatura vem a ${current}ª parcela?`}
                value={anchorInvoiceMonth ?? ''}
                onChange={(val) => set('anchorInvoiceMonth', val)}
                options={
                  invoiceOptions.length > 0
                    ? invoiceOptions.map((inv) => ({
                        value: inv.referenceMonth,
                        label: `${monthLabel(inv.referenceMonth)} · vence ${formatDate(inv.dueDate)} (${(INVOICE_STATUS_LABEL[inv.status] ?? inv.status).toLowerCase()})`,
                      }))
                    : selectedCard
                      ? [
                          {
                            value: selectedCard.currentInvoice.referenceMonth,
                            label: `${monthLabel(selectedCard.currentInvoice.referenceMonth)} · vence ${formatDate(selectedCard.currentInvoice.dueDate)} (aberta)`,
                          },
                        ]
                      : []
                }
              />
            </div>
          )}
          {ongoing && (
            <p className="muted field-hint">
              {onCard
                ? 'Escolha a fatura exata em que esta parcela aparece no app do banco (evita erro perto do dia de fechamento). As anteriores não entram.'
                : 'As parcelas anteriores não entram (já foram pagas). Informe abaixo o vencimento da próxima.'}
            </p>
          )}
          {!onCard && (
            <>
              <div className="field">
                <label htmlFor="firstDueDate">
                  {ongoing ? `Vencimento da ${current}ª parcela` : 'Vencimento da 1ª parcela'}
                </label>
                <input
                  id="firstDueDate"
                  type="date"
                  className="input"
                  value={firstDueDate}
                  onChange={(e) => e.target.value && set('firstDueDate', e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="adjust">Se vencer em fim de semana ou feriado</label>
                <SelectMenu
                  id="adjust"
                  ariaLabel="Se vencer em fim de semana ou feriado"
                  value={form.adjust}
                  onChange={(val) => set('adjust', val as EntryState['adjust'])}
                  options={[
                    { value: 'none', label: 'Manter a data' },
                    { value: 'next', label: 'Passar para o próximo dia útil' },
                    { value: 'previous', label: 'Antecipar para o dia útil anterior' },
                  ]}
                />
              </div>
            </>
          )}
          {previewItems.length > 0 && (
            <p className="split__preview" aria-live="polite">
              <strong>
                {ongoing && previewItems[0]
                  ? `Parcelas ${previewItems[0].number} a ${previewItems.at(-1)?.number ?? ''}: `
                  : ''}
                {previewItems.length}x de {formatBRL(previewItems.at(-1)?.amount ?? 0)}
                {previewItems[0] && previewItems[0].amount !== previewItems.at(-1)?.amount
                  ? ` (1ª de ${formatBRL(previewItems[0].amount)})`
                  : ''}
              </strong>
              {onCard ? (
                <span>
                  {ongoing ? `${previewItems[0]?.number ?? ''}ª` : '1ª'} na fatura de{' '}
                  {monthLabel(previewItems[0]?.invoiceMonth ?? '')}, última em{' '}
                  {monthLabel(previewItems.at(-1)?.invoiceMonth ?? '')}.
                </span>
              ) : (
                <span>
                  {ongoing ? `${previewItems[0]?.number ?? ''}ª` : '1ª'} vence em{' '}
                  {formatDate(previewItems[0]?.date ?? firstDueDate)}, última em{' '}
                  {formatDate(previewItems.at(-1)?.date ?? firstDueDate)}. Cada parcela fica
                  prevista na conta até você confirmar o pagamento.
                </span>
              )}
            </p>
          )}
        </div>
      )}

      {!isTransfer && !onCard && form.pix && (
        <div className="field">
          <label htmlFor="pixCounterparty">
            {form.kind === 'expense' ? 'Pix para quem' : 'Pix de quem'}
          </label>
          <input
            id="pixCounterparty"
            className="input"
            maxLength={120}
            placeholder="Nome ou chave"
            value={form.pixCounterparty}
            onChange={(e) => set('pixCounterparty', e.target.value)}
          />
        </div>
      )}

      {!isTransfer && (
        <fieldset className="fieldset">
          <legend className="field-label">Categoria</legend>
          <div className="category-grid">
            {shownCategories.map((c) => {
              const Icon = categoryIcon(c.icon);
              return (
                <button
                  key={c.id}
                  type="button"
                  className="category"
                  aria-pressed={form.categoryId === c.id}
                  onClick={() => set('categoryId', form.categoryId === c.id ? null : c.id)}
                >
                  <span
                    className="category__icon"
                    style={{ background: c.color ?? 'var(--muted)' }}
                  >
                    <Icon size={16} aria-hidden="true" />
                  </span>
                  <span className="category__name">{c.name}</span>
                </button>
              );
            })}
            {kindCategories.length > VISIBLE_CATEGORIES && selectedIndex < VISIBLE_CATEGORIES && (
              <button
                type="button"
                className="category"
                aria-expanded={allCategories}
                onClick={() => setAllCategories((v) => !v)}
              >
                <span className="category__icon category__icon--more">
                  {allCategories ? (
                    <ChevronUp size={16} aria-hidden="true" />
                  ) : (
                    <ChevronDown size={16} aria-hidden="true" />
                  )}
                </span>
                <span className="category__name">{allCategories ? 'Menos' : 'Mais'}</span>
              </button>
            )}
          </div>
        </fieldset>
      )}

      <div className="card entry__details">
        <div className="entry__row">
          <label htmlFor="description">Descrição</label>
          <input
            id="description"
            className="entry__input"
            maxLength={120}
            placeholder={
              kindCategories.find((c) => c.id === form.categoryId)?.name ?? KIND_LABEL[form.kind]
            }
            value={form.description}
            onChange={(e) => set('description', e.target.value)}
          />
        </div>
        <div className="entry__row">
          <label htmlFor="account">{isTransfer ? 'De' : 'Onde'}</label>
          <SelectMenu
            id="account"
            compact
            ariaLabel={isTransfer ? 'De' : 'Onde'}
            value={form.accountId}
            disabled={transferAccountsLocked}
            onChange={(value) => {
              setForm((f) => ({
                ...f,
                accountId: value,
                ...(isCardTarget(value) ? { pix: false } : { installments: 1 }),
              }));
            }}
            options={targetMenuOptions}
          />
        </div>
        {isTransfer && !transferAccountsLocked && (
          <div className="entry__row">
            <label htmlFor="toAccount">Para</label>
            <SelectMenu
              id="toAccount"
              compact
              ariaLabel="Para"
              value={form.toAccountId}
              disabled={transferAccountsLocked}
              placeholder="Escolha a conta"
              onChange={(val) => set('toAccountId', val)}
              options={[{ value: '', label: 'Escolha a conta' }, ...accountMenuOptions]}
            />
          </div>
        )}
        <div className="entry__row entry__row--date">
          <span className="entry__label" id="date-label">
            Data
          </span>
          <div className="entry__dates" role="group" aria-labelledby="date-label">
            <button
              type="button"
              className="chip"
              aria-pressed={!otherDate && form.date === today()}
              onClick={() => {
                setOtherDate(false);
                set('date', today());
              }}
            >
              Hoje
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={!otherDate && form.date === addDays(today(), -1)}
              onClick={() => {
                setOtherDate(false);
                set('date', addDays(today(), -1));
              }}
            >
              Ontem
            </button>
            <button
              type="button"
              className="chip"
              aria-pressed={otherDate}
              onClick={() => setOtherDate(true)}
            >
              Outra
            </button>
          </div>
        </div>
        {otherDate && (
          <div className="entry__row">
            <label htmlFor="date">Dia</label>
            <input
              id="date"
              type="date"
              className="entry__input"
              value={form.date}
              onChange={(e) => e.target.value && set('date', e.target.value)}
            />
          </div>
        )}
      </div>

      {sameAccounts && (
        <p className="field-error" role="alert">
          Escolha contas diferentes para a transferência.
        </p>
      )}

      {splitting ? null : onCard ? (
        future ? (
          <p className="alert">
            Compra com data futura fica como <strong>prevista</strong> na fatura.
          </p>
        ) : null
      ) : future ? (
        <p className="alert">
          {formatDate(form.date)} ainda não chegou: fica como <strong>previsto</strong> e entra no
          saldo previsto. Confirme quando acontecer.
        </p>
      ) : (
        <label className="toggle">
          <input
            type="checkbox"
            checked={form.done}
            onChange={(e) => set('done', e.target.checked)}
          />
          <span>
            <strong>{DONE_LABEL[form.kind]}</strong>
            <span className="muted">Desmarque para deixar como previsto.</span>
          </span>
        </label>
      )}

      <details className="entry__more">
        <summary>Observações e opções especiais</summary>
        {!isTransfer && !splitting && (
          <div className="entry__row" style={{ marginBottom: 12 }}>
            <label htmlFor="specialKind">Natureza</label>
            <SelectMenu
              id="specialKind"
              compact
              ariaLabel="Natureza"
              value={form.specialKind ?? ''}
              onChange={(v) => {
                const nextSpecial = v === 'reimbursement' || v === 'third_party' ? v : null;
                setForm((f) => ({
                  ...f,
                  specialKind: nextSpecial,
                  ...(nextSpecial !== 'reimbursement' ? { reimbursesTransactionId: null } : {}),
                }));
              }}
              options={[
                {
                  value: '',
                  label: form.kind === 'income' ? 'Receita comum' : 'Despesa comum',
                },
                ...(form.kind === 'income'
                  ? [{ value: 'reimbursement', label: 'Reembolso (não conta como renda)' }]
                  : []),
                { value: 'third_party', label: 'Valor de terceiro (em trânsito)' },
              ]}
            />
          </div>
        )}
        {!isTransfer &&
          !splitting &&
          form.kind === 'income' &&
          form.specialKind === 'reimbursement' &&
          recentExpenses.length > 0 && (
            <div className="field" style={{ marginBottom: 12 }}>
              <label htmlFor="reimbursesTx">Qual despesa está sendo reembolsada? (opcional)</label>
              <SelectMenu
                id="reimbursesTx"
                compact
                searchable
                ariaLabel="Qual despesa está sendo reembolsada?"
                searchPlaceholder="Buscar despesa ou valor…"
                value={form.reimbursesTransactionId ?? ''}
                onChange={(val) => set('reimbursesTransactionId', val || null)}
                options={[
                  { value: '', label: 'Não vincular agora' },
                  ...recentExpenses.map((ex) => ({
                    value: ex.id,
                    label: ex.description,
                    subtitle: `${formatDate(ex.date)} · ${formatBRL(ex.amount)}`,
                  })),
                ]}
              />
              <span className="muted field-hint">
                Vincular abate o valor líquido nos relatórios e orçamentos do mês da compra.
              </span>
            </div>
          )}
        <textarea
          className="input"
          maxLength={2000}
          aria-label="Observações"
          value={form.notes}
          onChange={(e) => set('notes', e.target.value)}
        />
      </details>

      <button
        type="submit"
        className={`btn btn--primary btn--block entry__save entry__save--${form.kind}`}
        disabled={pending || !ready}
      >
        {pending
          ? 'Salvando…'
          : (submitLabel ??
            (form.repeat && !isTransfer
              ? 'Salvar e repetir todo mês'
              : splitting
                ? `Parcelar em ${form.installments}x`
                : onCard
                  ? form.kind === 'income'
                    ? 'Salvar estorno'
                    : 'Salvar compra'
                  : `Salvar ${KIND_LABEL[form.kind].toLowerCase()}`))}
      </button>
    </form>
  );
}
