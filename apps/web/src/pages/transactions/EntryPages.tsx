import type { QuickEntryParseResponse, Transaction, TransactionList } from '@finapp/shared';
import { useRef, useState } from 'react';
import { api, spacePath } from '../../lib/api';
import { enqueueEntry, isOffline } from '../../lib/offline-queue';
import { Camera, Landmark, Sparkles, Trash2 } from 'lucide-react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { monthLabel, today } from '../../lib/dates';
import { countCategoryUse } from '../../lib/category-usage';
import { money } from '../../lib/format';
import { readLastAccount, saveLastAccount } from '../../lib/last-account';
import {
  useAccounts,
  useCards,
  useCategories,
  useConvertToInvoicePayment,
  useConvertToTransfer,
  useCreatePlan,
  useCreateTransaction,
  useCreateTransfer,
  useDeleteTransaction,
  useRecurrenceMutations,
  useSettleTransaction,
  useSpaceId,
  useTransaction,
  useTransactions,
  useUpdateTransaction,
} from '../../lib/queries';
import { Attachments } from './Attachments';
import { CoupleSplit } from './CoupleSplit';
import {
  CARD_PREFIX,
  EntryForm,
  errorText,
  isCardTarget,
  planBody,
  type EntryKind,
  type EntryState,
} from './EntryForm';

const SAVED: Record<EntryKind, string> = {
  expense: 'Despesa salva.',
  income: 'Receita salva.',
  transfer: 'Transferência salva.',
};

function describe(state: EntryState, categoryName: string | undefined) {
  const text = state.description.trim();
  if (text) return text;
  if (state.kind === 'transfer') return 'Transferência';
  if (state.pix && state.pixCounterparty.trim()) return `Pix ${state.pixCounterparty.trim()}`;
  return categoryName ?? (state.kind === 'income' ? 'Receita' : 'Despesa');
}

function NoAccounts() {
  return (
    <section className="card empty">
      <Landmark size={40} strokeWidth={1.5} aria-hidden="true" />
      <h2>Antes, cadastre uma conta</h2>
      <p className="muted">Todo lançamento sai de (ou entra em) uma conta.</p>
      <Link to="/contas/nova" className="btn btn--primary">
        Nova conta
      </Link>
    </section>
  );
}

/** Redimensiona a foto do comprovante no cliente (máx. 1024 px, JPEG 0.82) antes de enviar ao assistente. */
async function resizeReceiptImage(file: File, maxDim = 1024, quality = 0.82): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Não foi possível carregar a imagem.'));
      el.src = objectUrl;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Navegador sem suporte a conversão de imagem.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export function NewEntryPage() {
  const accounts = useAccounts();
  const cards = useCards();
  const categories = useCategories();
  const recentExpensesQuery = useTransactions({ type: 'expense', status: 'settled' });
  const createTx = useCreateTransaction();
  const createTransfer = useCreateTransfer();
  const createPlan = useCreatePlan();
  const recurrences = useRecurrenceMutations();
  const settle = useSettleTransaction();
  const spaceId = useSpaceId();
  const remove = useDeleteTransaction();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  // `?parcelado=andamento` (de Parcelamentos): abre no parcelado que já está sendo pago.
  const [params] = useSearchParams();
  const ongoingPlan = params.get('parcelado') === 'andamento';
  const [quickText, setQuickText] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [quickHint, setQuickHint] = useState<string | null>(null);
  const [quickOverride, setQuickOverride] = useState<Partial<EntryState> | null>(null);
  const [formKey, setFormKey] = useState(0);
  const imageInputRef = useRef<HTMLInputElement>(null);

  if (accounts.isPending || categories.isPending || cards.isPending) {
    return <div className="skeleton" style={{ height: 520 }} />;
  }
  const list = accounts.data ?? [];
  const cats = categories.data ?? [];
  if (list.length === 0) {
    return (
      <>
        <PageHeader title="Novo lançamento" back="/" />
        <NoAccounts />
      </>
    );
  }
  const cardList = cards.data ?? [];
  const last = readLastAccount();
  const known = [...list.map((a) => a.id), ...cardList.map((c) => `${CARD_PREFIX}${c.id}`)];
  const defaultAccount = (last && known.includes(last) ? last : list[0]?.id) ?? '';

  // Abriu o "+" direto (link, atalho do PWA): não há tela anterior no app.
  const back = () => (location.key === 'default' ? navigate('/lancamentos') : navigate(-1));

  const undo = (ids: string[]) => ({
    label: 'Desfazer',
    run: () => ids.slice(0, 1).forEach((id) => remove.mutate(id)),
  });

  const submit = (s: EntryState) => {
    saveLastAccount(s.accountId);
    if (s.categoryId) countCategoryUse(s.categoryId);
    const common = {
      amount: s.amount,
      date: s.date,
      status: s.done ? ('settled' as const) : ('planned' as const),
      notes: s.notes.trim() || null,
    };
    if (s.kind === 'transfer') {
      createTransfer.mutate(
        {
          ...common,
          fromAccountId: s.accountId,
          toAccountId: s.toAccountId,
          description: describe(s, undefined),
        },
        {
          onSuccess: (r) => {
            toast({ text: SAVED.transfer, action: undo(r.items.map((t) => t.id)) });
            back();
          },
        },
      );
      return;
    }
    const category = cats.find((c) => c.id === s.categoryId);
    const cardId = isCardTarget(s.accountId) ? s.accountId.slice(CARD_PREFIX.length) : null;
    if (s.repeat) {
      recurrences.create.mutate(
        {
          type: s.kind === 'income' ? 'income' : 'expense',
          description: describe(s, category?.name),
          amount: s.amount,
          frequency: 'monthly',
          dayRule: { kind: 'fixed_day', day: Number(s.date.slice(8, 10)) },
          startDate: s.date,
          ...(cardId ? { cardId } : { accountId: s.accountId }),
          categoryId: s.categoryId,
          paymentMethod: cardId ? null : s.pix ? 'pix' : null,
        },
        {
          onSuccess: async (rec) => {
            // Já pago: confirma a ocorrência de hoje (no cartão ela já nasce efetivada).
            if (!cardId && s.done) {
              const list = await api<TransactionList>(
                spacePath(
                  spaceId,
                  `/transactions?from=${s.date}&to=${s.date}&accountId=${s.accountId}`,
                ),
              );
              const first = list.items.find((t) => t.recurrenceId === rec.id);
              if (first) await settle.mutateAsync({ id: first.id });
            }
            toast({ text: 'Salvo. Repete todo mês (veja em Fixas).' });
            back();
          },
        },
      );
      return;
    }
    if (s.kind === 'expense' && s.installments > 1) {
      createPlan.mutate(
        {
          description: describe(s, category?.name),
          ...planBody(s, cardId),
          categoryId: s.categoryId,
        },
        {
          onSuccess: (plan) => {
            toast({
              text: s.ongoing
                ? `Parcelamento cadastrado a partir da ${planBody(s, cardId).startInstallment}ª parcela.`
                : cardId
                  ? `Compra parcelada em ${s.installments}x.`
                  : `Carnê de ${s.installments} parcelas criado.`,
            });
            navigate(`/parcelamentos/${plan.id}`, { replace: true });
          },
        },
      );
      return;
    }
    const body: Parameters<typeof createTx.mutate>[0] = {
      ...common,
      type: s.kind,
      ...(cardId ? { cardId } : { accountId: s.accountId }),
      categoryId: s.specialKind ? null : s.categoryId,
      ...(s.specialKind ? { specialKind: s.specialKind } : {}),
      ...(s.specialKind === 'reimbursement' && s.reimbursesTransactionId
        ? { reimbursesTransactionId: s.reimbursesTransactionId }
        : {}),
      description: describe(s, category?.name),
      paymentMethod: cardId ? null : s.pix ? 'pix' : null,
      pixCounterparty: !cardId && s.pix ? s.pixCounterparty.trim() || null : null,
    };
    createTx.mutate(body, {
      onError: (err) => {
        // Sem conexão: guarda no aparelho e envia quando a internet voltar.
        if (isOffline(err)) {
          enqueueEntry(spaceId, body);
          toast({ text: 'Sem conexão: lançamento guardado no aparelho, envio quando voltar.' });
          back();
        }
      },
      onSuccess: (t) => {
        const text = cardId
          ? s.kind === 'income'
            ? 'Estorno salvo.'
            : 'Compra salva.'
          : SAVED[s.kind];
        toast({ text, action: undo([t.id]) });
        back();
      },
    });
  };

  const applyParsedPreview = (res: QuickEntryParseResponse, label: string) => {
    const p = res.parsed;
    if (p.kind === 'loan_given' || p.kind === 'loan_received') {
      const loanLabel = p.kind === 'loan_given' ? 'empréstimo concedido' : 'empréstimo recebido';
      const val = p.amount ? money(p.amount, false) : 'valor a informar';
      setQuickHint(
        `Identificado como ${loanLabel} (${val}). Cadastre em Dívidas e empréstimos para controlar a devolução.`,
      );
      return;
    }
    const nextKind: EntryKind =
      p.kind === 'transfer'
        ? 'transfer'
        : p.kind === 'income' || p.kind === 'reimbursement'
          ? 'income'
          : 'expense';
    const nextAccount = p.cardId ? `${CARD_PREFIX}${p.cardId}` : (p.accountId ?? defaultAccount);
    setQuickOverride({
      kind: nextKind,
      amount: p.amount ?? 0,
      description: p.description,
      date: p.date,
      accountId: nextAccount,
      toAccountId: p.toAccountId ?? '',
      categoryId: p.categoryId,
      installments: p.installments ?? 1,
      specialKind:
        p.kind === 'reimbursement'
          ? 'reimbursement'
          : p.kind === 'third_party'
            ? 'third_party'
            : null,
    });
    setFormKey((k) => k + 1);
    setQuickHint(label);
  };

  const parseText = async () => {
    const text = quickText.trim();
    if (!text) return;
    setQuickBusy(true);
    setQuickHint(null);
    try {
      const res = await api<QuickEntryParseResponse>(spacePath(spaceId, '/quick-entry/parse'), {
        method: 'POST',
        body: { text },
      });
      applyParsedPreview(
        res,
        res.source === 'ai'
          ? 'Prévia preenchida com ajuda do assistente. Confira e clique em salvar.'
          : 'Prévia preenchida automaticamente. Confira e clique em salvar.',
      );
    } catch (err) {
      setQuickHint(errorText(err));
    } finally {
      setQuickBusy(false);
    }
  };

  const parseImage = async (file: File) => {
    setImageBusy(true);
    setQuickHint('Lendo comprovante (pode levar alguns segundos)…');
    try {
      const imageBase64 = await resizeReceiptImage(file);
      const res = await api<QuickEntryParseResponse>(
        spacePath(spaceId, '/quick-entry/parse-image'),
        { method: 'POST', body: { imageBase64 } },
      );
      applyParsedPreview(
        res,
        'Prévia extraída da imagem. Confira todos os campos e clique em salvar.',
      );
    } catch (err) {
      setQuickHint(errorText(err));
    } finally {
      setImageBusy(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  return (
    <>
      <PageHeader title="Novo lançamento" back="/" />
      <section className="card card--pad stack" style={{ marginBottom: 12 }}>
        <form
          className="inline-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void parseText();
          }}
        >
          <input
            className="input"
            aria-label="Lançamento por texto"
            placeholder="Ex.: Gastei 52,90 no mercado hoje pelo Nubank"
            value={quickText}
            onChange={(e) => setQuickText(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn--ghost"
            disabled={quickBusy || imageBusy || !quickText.trim()}
          >
            <Sparkles size={16} aria-hidden="true" /> {quickBusy ? 'Lendo…' : 'Interpretar'}
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            style={{ display: 'none' }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void parseImage(file);
            }}
          />
          <button
            type="button"
            className="btn btn--ghost"
            disabled={quickBusy || imageBusy}
            onClick={() => imageInputRef.current?.click()}
          >
            <Camera size={16} aria-hidden="true" /> {imageBusy ? 'Lendo foto…' : 'Comprovante'}
          </button>
        </form>
        {(quickBusy || imageBusy) && (
          <AiLoadingBanner
            compact
            label={imageBusy ? 'Lendo comprovante…' : 'Interpretando lançamento…'}
            hint={imageBusy ? 'Extraindo valor, data e estabelecimento.' : undefined}
          />
        )}
        {quickHint && !quickBusy && !imageBusy && (
          <p className="muted" role="status">
            {quickHint}{' '}
            {quickHint.includes('Dívidas e empréstimos') && (
              <Link to="/dividas/nova">Abrir Dívidas e empréstimos</Link>
            )}
          </p>
        )}
      </section>
      <EntryForm
        key={formKey}
        initial={{
          kind: 'expense',
          amount: 0,
          categoryId: null,
          description: '',
          accountId: defaultAccount,
          toAccountId: '',
          date: today(),
          done: true,
          pix: false,
          pixCounterparty: '',
          notes: '',
          installments: ongoingPlan ? 10 : 1,
          firstDueDate: '',
          adjust: 'none',
          ...(ongoingPlan
            ? {
                accountId: cardList[0] ? `card:${cardList[0].id}` : defaultAccount,
                ongoing: true,
                currentInstallment: 2,
                amountIs: 'installment' as const,
              }
            : {}),
          ...(quickOverride ?? {}),
        }}
        accounts={list}
        cards={cardList}
        categories={cats}
        recentExpenses={recentExpensesQuery.data?.pages.flatMap((p) => p.items) ?? []}
        pending={
          createTx.isPending ||
          createTransfer.isPending ||
          createPlan.isPending ||
          recurrences.create.isPending
        }
        error={
          createTx.error ?? createTransfer.error ?? createPlan.error ?? recurrences.create.error
        }
        onSubmit={submit}
      />
    </>
  );
}

function kindOf(t: Transaction): EntryKind {
  if (t.type === 'income') return 'income';
  if (t.type === 'expense') return 'expense';
  return 'transfer';
}

function ConvertToTransferCard({
  transactionId,
  type,
  accountId,
  accounts,
}: {
  transactionId: string;
  type: 'income' | 'expense';
  accountId: string;
  accounts: { id: string; name: string }[];
}) {
  const others = accounts.filter((a) => a.id !== accountId);
  const [counterpart, setCounterpart] = useState(others[0]?.id ?? '');
  const convert = useConvertToTransfer(transactionId);
  const toast = useToast();
  const navigate = useNavigate();
  if (others.length === 0) return null;
  return (
    <details className="card card--pad entry__more">
      <summary>Converter em transferência entre contas</summary>
      <div className="form">
        <p className="muted">
          Use se este lançamento foi um Pix ou TED entre suas próprias contas (remove dos relatórios
          de gasto/receita e cria o par na outra conta).
        </p>
        {convert.isError && (
          <p className="alert alert--error" role="alert">
            {errorText(convert.error)}
          </p>
        )}
        <div className="field">
          <label htmlFor="conv-transfer-acc">
            {type === 'expense' ? 'Transferência para' : 'Transferência de'}
          </label>
          <select
            id="conv-transfer-acc"
            className="input"
            value={counterpart}
            onChange={(e) => setCounterpart(e.target.value)}
          >
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!counterpart || convert.isPending}
          onClick={() =>
            convert.mutate(counterpart, {
              onSuccess: () => {
                toast({ text: 'Convertido em transferência.' });
                navigate('/lancamentos');
              },
            })
          }
        >
          {convert.isPending ? 'Convertendo…' : 'Converter em transferência'}
        </button>
      </div>
    </details>
  );
}

function ConvertToInvoicePaymentCard({
  transactionId,
  cards,
}: {
  transactionId: string;
  cards: { id: string; name: string; invoiceToPay: { referenceMonth: string } }[];
}) {
  const [cardId, setCardId] = useState(cards[0]?.id ?? '');
  const [referenceMonth, setReferenceMonth] = useState(
    cards[0]?.invoiceToPay.referenceMonth ?? today().slice(0, 7),
  );
  const convert = useConvertToInvoicePayment(transactionId);
  const toast = useToast();
  const navigate = useNavigate();
  if (cards.length === 0) return null;
  return (
    <details className="card card--pad entry__more">
      <summary>Converter em pagamento de fatura</summary>
      <div className="form">
        <p className="muted">
          Liga esta despesa a uma fatura de cartão (tira dos relatórios de gasto e registra o
          pagamento na fatura).
        </p>
        {convert.isError && (
          <p className="alert alert--error" role="alert">
            {errorText(convert.error)}
          </p>
        )}
        <div className="field-row">
          <div className="field">
            <label htmlFor="conv-inv-card">Cartão</label>
            <select
              id="conv-inv-card"
              className="input"
              value={cardId}
              onChange={(e) => {
                const next = cards.find((c) => c.id === e.target.value);
                setCardId(e.target.value);
                if (next) setReferenceMonth(next.invoiceToPay.referenceMonth);
              }}
            >
              {cards.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="conv-inv-month">Fatura (mês)</label>
            <input
              id="conv-inv-month"
              type="month"
              className="input"
              value={referenceMonth}
              onChange={(e) => e.target.value && setReferenceMonth(e.target.value)}
            />
          </div>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!cardId || !referenceMonth || convert.isPending}
          onClick={() =>
            convert.mutate(
              { cardId, referenceMonth },
              {
                onSuccess: () => {
                  toast({ text: 'Pagamento de fatura registrado.' });
                  navigate(`/cartoes?cartao=${cardId}&mes=${referenceMonth}`);
                },
              },
            )
          }
        >
          {convert.isPending ? 'Convertendo…' : 'Converter em pagamento de fatura'}
        </button>
      </div>
    </details>
  );
}

export function EditEntryPage() {
  const { id = '' } = useParams();
  const tx = useTransaction(id);
  const accounts = useAccounts({ includeArchived: true });
  const cards = useCards({ includeArchived: true });
  const categories = useCategories();
  const recentExpensesQuery = useTransactions({ type: 'expense', status: 'settled' });
  const update = useUpdateTransaction(id);
  const remove = useDeleteTransaction();
  const navigate = useNavigate();
  const location = useLocation();
  const toast = useToast();
  const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate('/lancamentos'));

  if (tx.isPending || accounts.isPending || categories.isPending || cards.isPending) {
    return <div className="skeleton" style={{ height: 520 }} />;
  }
  if (tx.isError || !tx.data) {
    return (
      <>
        <PageHeader title="Lançamento" back="/lancamentos" />
        <p className="alert alert--error" role="alert">
          {errorText(tx.error)}
        </p>
      </>
    );
  }
  const t = tx.data;
  const kind = kindOf(t);

  const deleteButton = (
    <button
      type="button"
      className="btn btn--danger"
      disabled={remove.isPending}
      onClick={() => {
        const what = t.transferId ? 'esta transferência (as duas contas)' : `"${t.description}"`;
        if (!window.confirm(`Excluir ${what}?`)) return;
        remove.mutate(t.id, {
          onSuccess: () => {
            toast({ text: 'Lançamento excluído.' });
            goBack();
          },
        });
      }}
    >
      <Trash2 size={18} aria-hidden="true" />
      Excluir
    </button>
  );

  if (t.type === 'adjustment') {
    return (
      <>
        <PageHeader title="Ajuste de saldo" back="/lancamentos" />
        <section className="card card--pad form">
          <p>
            Ajuste de <strong className="num">{money(t.amount, false, true)}</strong> em{' '}
            {accounts.data?.find((a) => a.id === t.accountId)?.name ?? 'conta'}.
          </p>
          <p className="muted">
            Ajustes não são editados: exclua e ajuste o saldo de novo na tela da conta.
          </p>
          {deleteButton}
        </section>
      </>
    );
  }

  if (t.installmentPlanId) {
    return (
      <>
        <PageHeader title={t.description} back="/lancamentos" />
        <section className="card card--pad form">
          <p>
            Parcela <strong>{t.installmentNumber}</strong> de um parcelamento, valor{' '}
            <strong className="num">{money(t.amount)}</strong>.
          </p>
          <p className="muted">
            Valor e data vêm do parcelamento. Para mudar, antecipe ou cancele por lá.
          </p>
          <Link to={`/parcelamentos/${t.installmentPlanId}`} className="btn btn--primary">
            Ver parcelamento
          </Link>
        </section>
      </>
    );
  }

  const isTransfer = Boolean(t.transferId);
  const isCardItem = Boolean(t.cardId);
  const invoiceCardId = t.invoiceCardId ?? t.cardId;
  return (
    <>
      <PageHeader title={isTransfer ? 'Transferência' : t.description} back="/lancamentos" />
      {t.debtInstallmentId && t.debtId && (
        <Link to={`/dividas/${t.debtId}`} className="alert alert--link">
          Este lançamento faz parte de uma dívida → abrir dívida
        </Link>
      )}
      {t.invoicePaymentId && invoiceCardId && (
        <Link
          to={
            t.invoiceMonth
              ? `/cartoes?cartao=${invoiceCardId}&mes=${t.invoiceMonth}`
              : `/cartoes?cartao=${invoiceCardId}`
          }
          className="alert alert--link"
        >
          Este lançamento é o pagamento da fatura
          {t.invoiceMonth ? ` de ${monthLabel(t.invoiceMonth)}` : ''} → abrir fatura
        </Link>
      )}
      {!t.invoicePaymentId && isCardItem && t.invoiceMonth && (
        <Link
          to={`/cartoes?cartao=${t.cardId}&mes=${t.invoiceMonth}`}
          className="alert alert--link"
        >
          Este lançamento faz parte da fatura de {monthLabel(t.invoiceMonth)} → abrir fatura
        </Link>
      )}
      {isTransfer && (
        <p className="muted">
          {t.type === 'transfer_out' ? 'Saída' : 'Entrada'} desta transferência. Valor, data e
          descrição mudam nas duas contas.
        </p>
      )}
      <EntryForm
        key={t.id}
        lockKind
        transferAccountsLocked={isTransfer || isCardItem}
        cards={cards.data ?? []}
        initial={{
          kind,
          amount: t.amount,
          categoryId:
            (t.specialKind ?? (t.reimbursesTransactionId ? 'reimbursement' : null))
              ? null
              : t.categoryId,
          description: t.description,
          accountId: t.cardId ? `${CARD_PREFIX}${t.cardId}` : (t.accountId ?? ''),
          toAccountId: '',
          date: t.date,
          done: t.status === 'settled',
          pix: t.paymentMethod === 'pix',
          pixCounterparty: t.pixCounterparty ?? '',
          notes: t.notes ?? '',
          installments: 1,
          firstDueDate: '',
          adjust: 'none',
          reimbursesTransactionId: t.reimbursesTransactionId ?? null,
          specialKind: t.specialKind ?? (t.reimbursesTransactionId ? 'reimbursement' : null),
        }}
        accounts={accounts.data ?? []}
        categories={categories.data ?? []}
        recentExpenses={(recentExpensesQuery.data?.pages.flatMap((p) => p.items) ?? []).filter(
          (ex) => ex.id !== t.id,
        )}
        pending={update.isPending}
        error={update.error}
        submitLabel="Salvar alterações"
        onSubmit={(s) => {
          const common = {
            amount: s.amount,
            date: s.date,
            status: s.done ? ('settled' as const) : ('planned' as const),
            description: s.description.trim() || t.description,
            notes: s.notes.trim() || null,
          };
          update.mutate(
            isTransfer
              ? common
              : isCardItem
                ? {
                    ...common,
                    categoryId: s.specialKind ? null : s.categoryId,
                    ...(s.specialKind !== undefined ? { specialKind: s.specialKind } : {}),
                    reimbursesTransactionId:
                      s.specialKind === 'reimbursement'
                        ? (s.reimbursesTransactionId ?? null)
                        : null,
                  }
                : {
                    ...common,
                    accountId: s.accountId,
                    categoryId: s.specialKind ? null : s.categoryId,
                    ...(s.specialKind !== undefined ? { specialKind: s.specialKind } : {}),
                    reimbursesTransactionId:
                      s.specialKind === 'reimbursement'
                        ? (s.reimbursesTransactionId ?? null)
                        : null,
                    paymentMethod: s.pix
                      ? 'pix'
                      : t.paymentMethod === 'pix'
                        ? null
                        : t.paymentMethod,
                    pixCounterparty: s.pix ? s.pixCounterparty.trim() || null : null,
                  },
            {
              onSuccess: () => {
                toast({ text: 'Lançamento salvo.' });
                goBack();
              },
            },
          );
        }}
      />
      {t.type === 'expense' && !isTransfer && (
        <CoupleSplit transactionId={t.id} amount={t.amount} />
      )}
      {!isTransfer &&
        !isCardItem &&
        !t.debtInstallmentId &&
        !t.invoicePaymentId &&
        t.accountId &&
        (t.type === 'income' || t.type === 'expense') && (
          <ConvertToTransferCard
            transactionId={t.id}
            type={t.type}
            accountId={t.accountId}
            accounts={accounts.data ?? []}
          />
        )}
      {!isTransfer &&
        !isCardItem &&
        !t.debtInstallmentId &&
        !t.invoicePaymentId &&
        t.accountId &&
        t.type === 'expense' &&
        t.status === 'settled' && (
          <ConvertToInvoicePaymentCard transactionId={t.id} cards={cards.data ?? []} />
        )}
      {!isTransfer && <Attachments transactionId={t.id} />}
      {deleteButton}
    </>
  );
}
