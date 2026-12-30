import type { Goal } from '@finapp/shared';
import { Archive, Flag, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { api, spacePath } from '../../lib/api';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import {
  useAccounts,
  useGoalDeposits,
  useGoalMutations,
  useGoals,
  useSpaceId,
} from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

interface Draft {
  id: string | null;
  name: string;
  targetAmount: number;
  targetDate: string;
  accountId: string;
  trackAccountBalance: boolean;
  savedAmount: number;
}

const EMPTY: Draft = {
  id: null,
  name: '',
  targetAmount: 0,
  targetDate: '',
  accountId: '',
  trackAccountBalance: false,
  savedAmount: 0,
};

const STATUS_TEXT: Record<Goal['status'], string> = {
  done: 'Meta batida',
  on_track: '',
  overdue: 'Prazo vencido',
  no_date: 'Sem prazo',
};

function GoalCard({
  goal,
  onEdit,
  onDeposit,
}: {
  goal: Goal;
  onEdit: () => void;
  onDeposit: () => void;
}) {
  const { hidden } = useHiddenValues();
  const pct = Math.round(goal.ratio * 100);
  const [showHistory, setShowHistory] = useState(false);
  const history = useGoalDeposits(goal.id, showHistory);
  const { undoDeposit } = useGoalMutations();
  return (
    <li className="goal-row">
      <div className="goal-row__head">
        <strong>{goal.name}</strong>
        {STATUS_TEXT[goal.status] && (
          <span className={`budget-tag budget-tag--${goal.status === 'done' ? 'ok' : 'warning'}`}>
            {STATUS_TEXT[goal.status]}
          </span>
        )}
      </div>
      <span
        className="progress progress--large"
        role="progressbar"
        aria-label={`${goal.name}: ${pct}% da meta`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <span className="budget-bar budget-bar--ok" style={{ width: `${pct}%` }} />
      </span>
      <span className="muted">
        {money(goal.saved, hidden)} guardados de {money(goal.targetAmount, hidden)} ({pct}%)
      </span>
      {goal.trackAccountBalance && goal.accountName && (
        <span className="muted">Acompanha automaticamente o saldo de {goal.accountName}.</span>
      )}
      {!goal.trackAccountBalance &&
        goal.accountName &&
        goal.accountBalance !== null &&
        goal.reservedInAccount !== null && (
          <span
            className={goal.reservedInAccount > goal.accountBalance ? 'muted expense' : 'muted'}
            role={goal.reservedInAccount > goal.accountBalance ? 'alert' : undefined}
          >
            Em {goal.accountName}: {money(goal.reservedInAccount, hidden)} reservados nas metas
            {goal.reservedInAccount > goal.accountBalance
              ? `, mais que o saldo de ${money(goal.accountBalance, hidden)}.`
              : ` de ${money(goal.accountBalance, hidden)} de saldo.`}
          </span>
        )}
      {goal.status === 'on_track' && goal.suggestedMonthly !== null && (
        <span>
          Guarde <strong className="num">{money(goal.suggestedMonthly, hidden)}</strong> por mês até{' '}
          {goal.targetDate ? formatDate(goal.targetDate) : ''} ({goal.monthsLeft}{' '}
          {goal.monthsLeft === 1 ? 'mês' : 'meses'}).
        </span>
      )}
      {goal.status === 'overdue' && (
        <span>Faltam {money(goal.remaining, hidden)}. Ajuste o prazo para recalcular.</span>
      )}
      {goal.status === 'no_date' && (
        <span className="muted">
          Falta {money(goal.remaining, hidden)}. Defina um prazo para ver o aporte mensal.
        </span>
      )}
      <div className="form-actions">
        {!goal.archived &&
          (goal.trackAccountBalance ? (
            <Link to="/contas" className="btn">
              Guardar em Contas
            </Link>
          ) : (
            <button type="button" className="btn" onClick={onDeposit}>
              Guardar / retirar
            </button>
          ))}
        {!goal.trackAccountBalance && (
          <button
            type="button"
            className="btn"
            aria-expanded={showHistory}
            onClick={() => setShowHistory((v) => !v)}
          >
            Histórico
          </button>
        )}
        <button type="button" className="btn" onClick={onEdit}>
          Editar
        </button>
      </div>
      {showHistory && (
        <div className="stack">
          {undoDeposit.isError && (
            <p className="alert alert--error" role="alert">
              {errorText(undoDeposit.error)}
            </p>
          )}
          {history.isSuccess && history.data.length === 0 && (
            <p className="muted">Nenhum aporte ainda.</p>
          )}
          <ul className="list">
            {(history.data ?? []).map((d) => (
              <li key={d.id} className="row-link">
                <span className="row-link__main">
                  <strong className={`num ${d.amount < 0 ? 'expense' : 'income'}`}>
                    {money(d.amount, hidden, true)}
                  </strong>
                  <span className="muted">
                    {formatDate(d.date)}
                    {d.note ? ` · ${d.note}` : ''}
                  </span>
                </span>
                {!goal.archived && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label="Desfazer este movimento"
                    disabled={undoDeposit.isPending}
                    onClick={() => undoDeposit.mutate({ goalId: goal.id, depositId: d.id })}
                  >
                    <Undo2 size={18} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </li>
  );
}

/** Metas de poupança (RN 8): alvo, prazo, aporte mensal sugerido. */
export function GoalsPage() {
  const toast = useToast();
  const spaceId = useSpaceId();
  const goals = useGoals();
  const [review, setReview] = useState<{
    source: 'ai' | 'deterministic';
    summary: string;
    totalMonthlySuggested: number;
    avgMonthlySurplus: number;
    feasible: boolean;
  } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);

  const loadReview = async () => {
    setReviewBusy(true);
    try {
      const res = await api<{
        source: 'ai' | 'deterministic';
        summary: string;
        totalMonthlySuggested: number;
        avgMonthlySurplus: number;
        feasible: boolean;
      }>(spacePath(spaceId, '/goals/ai-review'));
      setReview(res);
    } catch (err) {
      toast({ text: errorText(err) });
    } finally {
      setReviewBusy(false);
    }
  };
  const accounts = useAccounts();
  const { create, update, deposit, remove } = useGoalMutations();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [dep, setDep] = useState<{ id: string; name: string; amount: number; out: boolean } | null>(
    null,
  );
  const [showArchived, setShowArchived] = useState(false);

  const all = goals.data ?? [];
  const items = all.filter((g) => !g.archived);
  const archived = all.filter((g) => g.archived);
  const error = create.error ?? update.error ?? deposit.error ?? remove.error;
  const mutating = create.isPending || update.isPending || remove.isPending;

  const edit = (g: Goal) =>
    setDraft({
      id: g.id,
      name: g.name,
      targetAmount: g.targetAmount,
      targetDate: g.targetDate ?? '',
      accountId: g.accountId ?? '',
      trackAccountBalance: g.trackAccountBalance,
      savedAmount: 0,
    });

  const done = (text: string) => {
    setDraft(null);
    setDep(null);
    toast({ text });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft || !draft.name.trim() || draft.targetAmount <= 0) return;
    if (draft.id) {
      update.mutate(
        {
          id: draft.id,
          name: draft.name.trim(),
          targetAmount: draft.targetAmount,
          targetDate: draft.targetDate || null,
          accountId: draft.accountId || null,
          trackAccountBalance: Boolean(draft.accountId && draft.trackAccountBalance),
        },
        { onSuccess: () => done('Meta salva.') },
      );
    } else {
      create.mutate(
        {
          name: draft.name.trim(),
          targetAmount: draft.targetAmount,
          targetDate: draft.targetDate || null,
          accountId: draft.accountId || null,
          trackAccountBalance: Boolean(draft.accountId && draft.trackAccountBalance),
          savedAmount: draft.trackAccountBalance ? 0 : draft.savedAmount,
        },
        { onSuccess: () => done('Meta criada.') },
      );
    }
  };

  return (
    <>
      <PageHeader
        title="Metas"
        back="/mais"
        action={
          !draft ? (
            <button type="button" className="btn btn--primary" onClick={() => setDraft(EMPTY)}>
              Nova
            </button>
          ) : undefined
        }
      />
      {items.length > 0 && !draft && (
        <section className="card card--pad stack" aria-label="Viabilidade das metas">
          <div className="section-head">
            <h2>Suas metas cabem no orçamento?</h2>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={reviewBusy}
              onClick={() => void loadReview()}
            >
              <Sparkles size={15} aria-hidden="true" />
              {reviewBusy ? 'Analisando…' : 'Analisar metas'}
            </button>
          </div>
          {reviewBusy && <AiLoadingBanner compact label="Analisando metas…" />}
          {review && !reviewBusy && (
            <div className="stack" role="status">
              <p>{review.summary}</p>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                style={{ justifySelf: 'start' }}
                onClick={() => setReview(null)}
              >
                Fechar análise
              </button>
            </div>
          )}
        </section>
      )}
      {goals.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(goals.error)}
        </p>
      )}
      {error && (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      )}

      {draft && (
        <form className="card card--pad form" onSubmit={submit}>
          <h2>{draft.id ? 'Editar meta' : 'Nova meta'}</h2>
          <div className="field">
            <label htmlFor="g-name">Nome</label>
            <input
              id="g-name"
              className="input"
              maxLength={120}
              placeholder="Ex.: Viagem, reserva de emergência"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="g-target">Valor da meta</label>
            <MoneyInput
              id="g-target"
              large
              value={draft.targetAmount}
              onChange={(targetAmount) => setDraft({ ...draft, targetAmount })}
            />
          </div>
          <div className="field">
            <label htmlFor="g-date">Prazo (opcional)</label>
            <input
              id="g-date"
              type="date"
              className="input"
              value={draft.targetDate}
              onChange={(e) => setDraft({ ...draft, targetDate: e.target.value })}
            />
          </div>
          <div className="field">
            <label htmlFor="g-account">Conta ou caixinha vinculada (opcional)</label>
            <SelectMenu
              id="g-account"
              ariaLabel="Conta ou caixinha vinculada"
              value={draft.accountId}
              onChange={(nextAcc) => {
                const chosen = (accounts.data ?? []).find((a) => a.id === nextAcc);
                setDraft({
                  ...draft,
                  accountId: nextAcc,
                  // Se escolheu uma caixinha, oferece acompanhar o saldo dela automaticamente.
                  trackAccountBalance: nextAcc
                    ? Boolean(chosen?.parentAccountId || draft.trackAccountBalance)
                    : false,
                });
              }}
              options={[
                { value: '', label: 'Nenhuma' },
                ...(accounts.data ?? []).map((a) => ({
                  value: a.id,
                  label: a.name,
                  ...(a.parentAccountId ? { badge: 'Caixinha' } : {}),
                })),
              ]}
            />
            {draft.accountId ? (
              <label className="toggle" style={{ marginTop: 8 }}>
                <input
                  type="checkbox"
                  checked={draft.trackAccountBalance}
                  onChange={(e) => setDraft({ ...draft, trackAccountBalance: e.target.checked })}
                />
                <span>
                  <strong>O guardado é o saldo desta caixinha/conta</strong>
                  <span className="muted">
                    {' '}
                    Atualiza sozinho quando você guarda, resgata ou lança rendimento. Desmarcado,
                    funciona como cofrinho no papel.
                  </span>
                </span>
              </label>
            ) : (
              <p className="muted">
                Cada meta guarda o próprio valor (cofrinho no papel), ou pode acompanhar o saldo de
                uma caixinha.
              </p>
            )}
          </div>
          {!draft.id && !draft.trackAccountBalance && (
            <div className="field">
              <label htmlFor="g-saved">Já guardado</label>
              <MoneyInput
                id="g-saved"
                value={draft.savedAmount}
                onChange={(savedAmount) => setDraft({ ...draft, savedAmount })}
              />
            </div>
          )}
          <div className="form-actions">
            {draft.id && (
              <>
                <button
                  type="button"
                  className="btn btn--danger"
                  disabled={mutating}
                  onClick={() => {
                    if (!window.confirm(`Remover a meta "${draft.name}"?`)) return;
                    remove.mutate(draft.id as string, { onSuccess: () => done('Meta removida.') });
                  }}
                >
                  <Trash2 size={18} aria-hidden="true" />
                  Remover
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={mutating}
                  onClick={() =>
                    update.mutate(
                      {
                        id: draft.id as string,
                        archived: !all.find((g) => g.id === draft.id)?.archived,
                      },
                      { onSuccess: () => done('Meta atualizada.') },
                    )
                  }
                >
                  <Archive size={18} aria-hidden="true" />
                  {all.find((g) => g.id === draft.id)?.archived ? 'Reabrir' : 'Arquivar'}
                </button>
              </>
            )}
            <button type="button" className="btn" onClick={() => setDraft(null)}>
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={mutating || !draft.name.trim() || draft.targetAmount <= 0}
            >
              {create.isPending || update.isPending ? 'Salvando…' : 'Salvar'}
            </button>
          </div>
        </form>
      )}

      {dep && (
        <form
          className="card card--pad form"
          onSubmit={(e) => {
            e.preventDefault();
            if (dep.amount <= 0) return;
            deposit.mutate(
              { id: dep.id, amount: dep.out ? -dep.amount : dep.amount },
              { onSuccess: () => done(dep.out ? 'Retirada registrada.' : 'Aporte registrado.') },
            );
          }}
        >
          <h2>{dep.name}</h2>
          <div className="segmented" role="group" aria-label="Tipo">
            <button
              type="button"
              aria-pressed={!dep.out}
              onClick={() => setDep({ ...dep, out: false })}
            >
              Guardar
            </button>
            <button
              type="button"
              aria-pressed={dep.out}
              onClick={() => setDep({ ...dep, out: true })}
            >
              Retirar
            </button>
          </div>
          <div className="field">
            <label htmlFor="g-dep">Valor</label>
            <MoneyInput
              id="g-dep"
              large
              autoFocus
              value={dep.amount}
              onChange={(amount) => setDep({ ...dep, amount })}
            />
          </div>
          <div className="form-actions">
            <button type="button" className="btn" onClick={() => setDep(null)}>
              Cancelar
            </button>
            <button
              type="submit"
              className="btn btn--primary"
              disabled={deposit.isPending || dep.amount <= 0}
            >
              {deposit.isPending ? 'Salvando…' : 'Confirmar'}
            </button>
          </div>
        </form>
      )}

      {goals.isPending && <div className="skeleton" style={{ height: 200 }} />}
      {goals.isSuccess && items.length === 0 && !draft && (
        <section className="card empty">
          <Flag size={40} strokeWidth={1.5} aria-hidden="true" />
          <h2>Nenhuma meta ainda</h2>
          <p className="muted">
            Defina quanto quer juntar e até quando. O app calcula quanto guardar por mês.
          </p>
          <button type="button" className="btn btn--primary" onClick={() => setDraft(EMPTY)}>
            Criar a primeira
          </button>
        </section>
      )}
      {items.length > 0 && (
        <ul className="list card">
          {items.map((g) => (
            <GoalCard
              key={g.id}
              goal={g}
              onEdit={() => edit(g)}
              onDeposit={() => setDep({ id: g.id, name: g.name, amount: 0, out: false })}
            />
          ))}
        </ul>
      )}
      {archived.length > 0 && (
        <>
          <button type="button" className="btn" onClick={() => setShowArchived((v) => !v)}>
            {showArchived ? 'Ocultar arquivadas' : `Arquivadas (${archived.length})`}
          </button>
          {showArchived && (
            <ul className="list card">
              {archived.map((g) => (
                <GoalCard key={g.id} goal={g} onEdit={() => edit(g)} onDeposit={() => undefined} />
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
