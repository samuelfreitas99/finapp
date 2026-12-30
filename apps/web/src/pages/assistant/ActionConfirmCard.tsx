import type { AssistantProposedAction, Reminder } from '@finapp/shared';
import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, X } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { MoneyInput } from '../../components/MoneyInput';
import { IntegerInput } from '../../components/NumberInputs';
import { useToast } from '../../components/Toast';
import { api } from '../../lib/api';
import {
  useAccounts,
  useCards,
  useCategories,
  useCreatePlan,
  useCreateTransaction,
  useCreateTransfer,
} from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

const CARD_PREFIX = 'card:';

function todayIso(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
}

function brlSimple(cents: number): string {
  return (cents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

interface ActionConfirmCardProps {
  action: AssistantProposedAction;
  status: 'pending' | 'saved' | 'cancelled';
  onStatusChange: (next: 'saved' | 'cancelled') => void;
  onNavigate?: () => void;
}

export function ActionConfirmCard({
  action,
  status,
  onStatusChange,
  onNavigate,
}: ActionConfirmCardProps) {
  if (action.type === 'create_reminder') {
    return (
      <ReminderConfirmCard
        action={action}
        status={status}
        onStatusChange={onStatusChange}
        onNavigate={onNavigate}
      />
    );
  }
  return (
    <EntryConfirmCard
      action={action}
      status={status}
      onStatusChange={onStatusChange}
      onNavigate={onNavigate}
    />
  );
}

function ReminderConfirmCard({
  action,
  status,
  onStatusChange,
  onNavigate,
}: {
  action: Extract<AssistantProposedAction, { type: 'create_reminder' }>;
  status: 'pending' | 'saved' | 'cancelled';
  onStatusChange: (next: 'saved' | 'cancelled') => void;
  onNavigate?: (() => void) | undefined;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const titleId = useId();
  const dateId = useId();
  const [title, setTitle] = useState(action.title);
  const [date, setDate] = useState(action.dueAt ? action.dueAt.slice(0, 10) : '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (status === 'saved') {
    return (
      <div className="chat-action-done">
        <CheckCircle2 size={16} aria-hidden="true" />
        <span>Lembrete salvo!</span>
        <Link to="/lembretes" onClick={onNavigate}>
          Ver lembretes
        </Link>
      </div>
    );
  }
  if (status === 'cancelled') {
    return <p className="chat-action-cancelled">Ação cancelada.</p>;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    setErr(null);
    try {
      await api<Reminder>('/api/reminders', {
        method: 'POST',
        body: {
          title: title.trim(),
          dueAt: date ? `${date}T09:00:00-03:00` : null,
          repeat: action.repeat,
        },
      });
      void qc.invalidateQueries({ queryKey: ['reminders'] });
      onStatusChange('saved');
      toast({ text: 'Lembrete criado!' });
    } catch (error) {
      setErr(errorText(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="chat-action-card" onSubmit={(e) => void submit(e)}>
      {err && (
        <p className="alert alert--error" role="alert">
          {err}
        </p>
      )}
      <div className="field">
        <label htmlFor={titleId}>Lembrete</label>
        <input
          id={titleId}
          className="input"
          placeholder="Ex.: Pagar a internet"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
        />
      </div>
      <div className="field">
        <label htmlFor={dateId}>Data (opcional)</label>
        <input
          id={dateId}
          type="date"
          className="input"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
      </div>
      <div className="chat-action-card__actions">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => onStatusChange('cancelled')}
        >
          <X size={15} aria-hidden="true" /> Cancelar
        </button>
        <button type="submit" className="btn btn--primary" disabled={busy || !title.trim()}>
          {busy ? 'Salvando…' : 'Criar lembrete'}
        </button>
      </div>
    </form>
  );
}

function EntryConfirmCard({
  action,
  status,
  onStatusChange,
  onNavigate,
}: {
  action: Extract<AssistantProposedAction, { type: 'create_entry' }>;
  status: 'pending' | 'saved' | 'cancelled';
  onStatusChange: (next: 'saved' | 'cancelled') => void;
  onNavigate?: (() => void) | undefined;
}) {
  const accounts = useAccounts();
  const cards = useCards();
  const categories = useCategories();
  const createTx = useCreateTransaction();
  const createTransfer = useCreateTransfer();
  const createPlan = useCreatePlan();
  const toast = useToast();
  const amountId = useId();
  const descId = useId();
  const dateId = useId();
  const targetId = useId();
  const toAccId = useId();
  const catId = useId();
  const instId = useId();

  const accList = accounts.data ?? [];
  const cardList = cards.data ?? [];
  const catList = categories.data ?? [];

  const defaultTarget = action.cardId ? `${CARD_PREFIX}${action.cardId}` : (action.accountId ?? '');

  const [description, setDescription] = useState(action.description);
  const [amount, setAmount] = useState(action.amount ?? 0);
  const [date, setDate] = useState(action.date);
  const [target, setTarget] = useState(defaultTarget);
  const [toAccountId, setToAccountId] = useState(action.toAccountId ?? '');
  const [categoryId, setCategoryId] = useState(action.categoryId ?? '');
  const [installments, setInstallments] = useState(
    action.installments && action.installments > 1 ? action.installments : 1,
  );
  const [amountMode, setAmountMode] = useState<'total' | 'installment'>('total');

  const isTransfer = action.kind === 'transfer';
  const isSpecial = action.kind === 'reimbursement' || action.kind === 'third_party';
  const effectiveTarget = target || accList[0]?.id || '';
  const isCardTarget = effectiveTarget.startsWith(CARD_PREFIX);
  const selectedCardId = isCardTarget ? effectiveTarget.slice(CARD_PREFIX.length) : '';
  const effectiveToAccountId =
    toAccountId || accList.find((a) => a.id !== effectiveTarget)?.id || accList[1]?.id || '';
  const sameAccountTransfer =
    isTransfer && Boolean(effectiveTarget) && effectiveTarget === effectiveToAccountId;
  const txType: 'income' | 'expense' =
    action.kind === 'income' || action.kind === 'reimbursement' ? 'income' : 'expense';
  const isInstallmentPlan = !isTransfer && !isSpecial && txType === 'expense' && installments > 1;
  const isFutureDate = date > todayIso();
  const entryStatus: 'settled' | 'planned' = isFutureDate ? 'planned' : 'settled';
  const totalAmountCents =
    isInstallmentPlan && amountMode === 'installment' ? amount * installments : amount;
  const catOptions = catList.filter((c) => c.kind === txType && !c.isSystem && !c.archived);

  if (status === 'saved') {
    const dest =
      isInstallmentPlan && !isCardTarget
        ? '/parcelamentos'
        : isCardTarget
          ? `/cartoes?cartao=${encodeURIComponent(selectedCardId)}`
          : `/lancamentos?mes=${encodeURIComponent(date.slice(0, 7))}`;
    const label =
      isInstallmentPlan && !isCardTarget
        ? 'Ver parcelamentos'
        : isCardTarget
          ? 'Ver cartões'
          : 'Ver lançamentos';
    return (
      <div className="chat-action-done">
        <CheckCircle2 size={16} aria-hidden="true" />
        <span>Salvo no FinApp!</span>
        <Link to={dest} onClick={onNavigate}>
          {label}
        </Link>
      </div>
    );
  }
  if (status === 'cancelled') {
    return <p className="chat-action-cancelled">Lançamento cancelado.</p>;
  }

  const busy = createTx.isPending || createTransfer.isPending || createPlan.isPending;
  const err = createTx.error ?? createTransfer.error ?? createPlan.error;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (amount <= 0 || !effectiveTarget) return;

    if (isTransfer) {
      const fromAcc = isCardTarget ? (accList[0]?.id ?? '') : effectiveTarget;
      const toAcc = effectiveToAccountId;
      if (!fromAcc || !toAcc || fromAcc === toAcc) return;
      createTransfer.mutate(
        {
          fromAccountId: fromAcc,
          toAccountId: toAcc,
          amount,
          date,
          status: entryStatus,
          description: description.trim() || 'Transferência',
        },
        {
          onSuccess: () => {
            onStatusChange('saved');
            toast({ text: 'Transferência salva!' });
          },
        },
      );
      return;
    }

    const cardId = isCardTarget ? effectiveTarget.slice(CARD_PREFIX.length) : null;
    if (isInstallmentPlan) {
      createPlan.mutate(
        {
          description: description.trim() || 'Compra parcelada',
          ...(cardId
            ? { cardId, firstDate: date }
            : { accountId: effectiveTarget, firstDueDate: date }),
          categoryId: categoryId || null,
          totalAmount: totalAmountCents,
          installments,
          startInstallment: 1,
        },
        {
          onSuccess: () => {
            onStatusChange('saved');
            toast({ text: 'Parcelamento criado!' });
          },
        },
      );
      return;
    }

    createTx.mutate(
      {
        type: txType,
        status: entryStatus,
        amount,
        date,
        description: description.trim() || (txType === 'income' ? 'Receita' : 'Despesa'),
        ...(cardId ? { cardId } : { accountId: effectiveTarget }),
        categoryId: isSpecial ? null : categoryId || null,
        ...(action.kind === 'reimbursement'
          ? { specialKind: 'reimbursement' as const }
          : action.kind === 'third_party'
            ? { specialKind: 'third_party' as const }
            : {}),
      },
      {
        onSuccess: () => {
          onStatusChange('saved');
          toast({ text: 'Lançamento salvo!' });
        },
      },
    );
  };

  return (
    <form className="chat-action-card" onSubmit={submit}>
      {err && (
        <p className="alert alert--error" role="alert">
          {errorText(err)}
        </p>
      )}
      <div className="field">
        <label htmlFor={descId}>Descrição</label>
        <input
          id={descId}
          className="input"
          placeholder={
            isTransfer ? 'Ex.: Transferência entre contas' : 'Ex.: Almoço, Mercado, Farmácia…'
          }
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required={!isTransfer}
        />
      </div>
      <div className="chat-action-card__grid">
        <div className="field">
          <label htmlFor={amountId}>
            {isInstallmentPlan && amountMode === 'installment' ? 'Valor da parcela' : 'Valor'}
          </label>
          <MoneyInput id={amountId} value={amount} onChange={setAmount} />
        </div>
        <div className="field">
          <label htmlFor={dateId}>Data</label>
          <input
            id={dateId}
            type="date"
            className="input"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </div>
      </div>
      {isFutureDate && !isInstallmentPlan && (
        <p className="muted">Será salvo como previsto (data futura).</p>
      )}
      {!isTransfer && !isSpecial && txType === 'expense' && (
        <div className="chat-action-card__grid">
          <div className="field">
            <label htmlFor={instId}>Parcelas (1 = à vista)</label>
            <IntegerInput
              id={instId}
              className="input"
              min={1}
              max={48}
              value={installments}
              onChange={setInstallments}
            />
          </div>
          {isInstallmentPlan && (
            <div className="field">
              <span>Valor informado é</span>
              <div className="segmented" role="group" aria-label="Tipo do valor">
                <button
                  type="button"
                  aria-pressed={amountMode === 'total'}
                  onClick={() => setAmountMode('total')}
                >
                  Total
                </button>
                <button
                  type="button"
                  aria-pressed={amountMode === 'installment'}
                  onClick={() => setAmountMode('installment')}
                >
                  Parcela
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      {isInstallmentPlan && amount > 0 && (
        <p className="muted">
          Total: <strong>{brlSimple(totalAmountCents)}</strong> ({installments}x de{' '}
          {brlSimple(Math.round(totalAmountCents / installments))})
        </p>
      )}
      <div className="field">
        <label htmlFor={targetId}>{isTransfer ? 'De qual conta' : 'Conta ou cartão'}</label>
        <select
          id={targetId}
          className="input"
          value={effectiveTarget}
          onChange={(e) => setTarget(e.target.value)}
        >
          <optgroup label="Contas">
            {accList.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </optgroup>
          {!isTransfer && cardList.length > 0 && (
            <optgroup label="Cartões">
              {cardList.map((c) => (
                <option key={c.id} value={`${CARD_PREFIX}${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
      </div>
      {isTransfer && (
        <div className="field">
          <label htmlFor={toAccId}>Para qual conta</label>
          <select
            id={toAccId}
            className="input"
            value={effectiveToAccountId}
            onChange={(e) => setToAccountId(e.target.value)}
          >
            {accList.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {!isTransfer && !isSpecial && (
        <div className="field">
          <label htmlFor={catId}>Categoria</label>
          <select
            id={catId}
            className="input"
            value={categoryId}
            onChange={(e) => setCategoryId(e.target.value)}
          >
            <option value="">Sem categoria</option>
            {catOptions.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {sameAccountTransfer && (
        <p className="alert alert--error" role="alert">
          Escolha contas de origem e destino diferentes.
        </p>
      )}
      <div className="chat-action-card__actions">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => onStatusChange('cancelled')}
        >
          <X size={15} aria-hidden="true" /> Cancelar
        </button>
        <button
          type="submit"
          className="btn btn--primary"
          disabled={busy || amount <= 0 || !effectiveTarget || sameAccountTransfer}
        >
          {busy ? 'Salvando…' : 'Confirmar e salvar'}
        </button>
      </div>
    </form>
  );
}
