import type { Account, AccountType, BalanceCheck, GapCandidateDto } from '@finapp/shared';
import { CheckCircle2 } from 'lucide-react';
import { useState } from 'react';
import { formatDate, money } from '../lib/format';
import { useHiddenValues } from '../lib/hidden-values';
import {
  useAdjustBalance,
  useCategories,
  useCreateTransaction,
  useDeleteTransaction,
  useSettleTransaction,
} from '../lib/queries';
import { useToast } from './Toast';

const YIELDING: AccountType[] = ['investment', 'savings', 'checking'];

const KIND_LABEL: Record<GapCandidateDto['kind'], string> = {
  planned: 'Previsto ainda não confirmado',
  possible_duplicate: 'Provável lançamento duplicado',
  extra_settled: 'Lançamento no app sem par no extrato',
  before_initial: 'Item de antes do início da conta',
};

/**
 * Mostra a comparação entre o saldo informado pelo banco (OFX ou manual) e o saldo do app,
 * lista possíveis explicações com ações rápidas e oferece o ajuste de saldo como última opção.
 */
export function BalanceCheckCard({
  account,
  check,
  mode,
  onRecheck,
}: {
  account: Account;
  check: BalanceCheck;
  /** `preview`: mostra o saldo após importar os itens prontos; `post`: saldo já gravado. */
  mode: 'preview' | 'post';
  /** Chamado depois de confirmar/excluir/ajustar para atualizar a conferência. */
  onRecheck?: () => void;
}) {
  const { hidden } = useHiddenValues();
  const toast = useToast();
  const settle = useSettleTransaction();
  const del = useDeleteTransaction();
  const adjust = useAdjustBalance();
  const createTx = useCreateTransaction();
  const categories = useCategories();
  const [showAdjust, setShowAdjust] = useState(false);
  const [asYield, setAsYield] = useState(account.type !== 'checking');

  const comparedBalance = mode === 'preview' ? check.projectedAppBalance : check.appBalance;
  const gain = check.bankBalance - comparedBalance;
  const canYield = gain > 0 && YIELDING.includes(account.type);
  const yieldCategory = (categories.data ?? []).find(
    (c) => c.kind === 'income' && !c.isSystem && c.name.toLowerCase() === 'rendimentos',
  );
  const busy = settle.isPending || del.isPending || adjust.isPending || createTx.isPending;

  const confirmPlanned = (item: GapCandidateDto) => {
    settle.mutate(
      { id: item.id },
      {
        onSuccess: () => {
          toast({ text: `Previsto "${item.description}" confirmado.` });
          onRecheck?.();
        },
      },
    );
  };

  const removeExtra = (item: GapCandidateDto) => {
    if (!window.confirm(`Excluir "${item.description}" (${formatDate(item.date)})?`)) return;
    del.mutate(item.id, {
      onSuccess: () => {
        toast({ text: `Lançamento "${item.description}" excluído.` });
        onRecheck?.();
      },
    });
  };

  const applyAdjust = () => {
    if (canYield && asYield) {
      createTx.mutate(
        {
          type: 'income',
          amount: gain,
          date: check.date,
          description: 'Rendimento',
          accountId: account.id,
          categoryId: yieldCategory?.id ?? null,
        },
        {
          onSuccess: () => {
            toast({ text: `Rendimento de ${money(gain)} lançado.` });
            setShowAdjust(false);
            onRecheck?.();
          },
        },
      );
      return;
    }
    adjust.mutate(
      { accountId: account.id, realBalance: check.bankBalance, date: check.date },
      {
        onSuccess: (r) => {
          toast({
            text: r.adjustment
              ? `Ajuste de ${money(r.adjustment.amount, false, true)} lançado.`
              : 'O saldo já estava certo.',
          });
          setShowAdjust(false);
          onRecheck?.();
        },
      },
    );
  };

  if (check.gap === 0) {
    return (
      <div className="alert" role="status">
        <p style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <CheckCircle2 size={18} aria-hidden="true" className="income" />
          <span>
            <strong>Saldo confere com o banco</strong> em {formatDate(check.date)}:{' '}
            <span className="num">{money(check.bankBalance, hidden)}</span>
            {mode === 'preview' ? ' (após importar)' : ''}.
          </span>
        </p>
      </div>
    );
  }

  return (
    <div className="alert stack" role="status">
      <p>
        <strong>Saldo no banco em {formatDate(check.date)}:</strong>{' '}
        <span className="num">{money(check.bankBalance, hidden)}</span> ·{' '}
        {mode === 'preview' ? 'no app após importar' : 'no app'}:{' '}
        <span className="num">{money(comparedBalance, hidden)}</span> ·{' '}
        <strong>
          diferença <span className="num">{money(check.gap, hidden, true)}</span>
        </strong>
      </p>

      {check.explanations.length > 0 && (
        <div className="stack">
          <p className="muted">
            {check.explanations.length === 1
              ? 'Possível explicação para a diferença:'
              : 'Possíveis explicações para a diferença:'}
          </p>
          <ul className="list">
            {check.explanations.map((exp, idx) => (
              <li key={idx} className="stack" style={{ padding: '8px 0' }}>
                {exp.items.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <span>
                      <strong>{item.description}</strong>{' '}
                      <span className="muted">
                        ({formatDate(item.date)} · {KIND_LABEL[item.kind]} ·{' '}
                        <span className="num">{money(item.amount, hidden)}</span>)
                      </span>
                    </span>
                    {mode === 'post' && item.kind === 'planned' && (
                      <button
                        type="button"
                        className="btn btn--ghost"
                        disabled={busy}
                        onClick={() => confirmPlanned(item)}
                      >
                        Confirmar previsto
                      </button>
                    )}
                    {mode === 'post' &&
                      (item.kind === 'possible_duplicate' || item.kind === 'extra_settled') && (
                        <button
                          type="button"
                          className="btn btn--ghost"
                          disabled={busy}
                          onClick={() => removeExtra(item)}
                        >
                          Excluir lançamento
                        </button>
                      )}
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}

      {mode === 'post' && (
        <div className="stack">
          {!showAdjust ? (
            <button type="button" className="btn" onClick={() => setShowAdjust(true)}>
              Ajustar saldo para {money(check.bankBalance, hidden)}
            </button>
          ) : (
            <div className="card card--pad stack">
              <p className="muted">
                Se não encontrou o motivo acima, o FinApp pode lançar a diferença de{' '}
                <span className="num">{money(gain, hidden, true)}</span> em {formatDate(check.date)}
                .
              </p>
              {canYield && (
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={asYield}
                    onChange={(e) => setAsYield(e.target.checked)}
                  />
                  <span>
                    <strong>Os {money(gain, hidden)} a mais são rendimento</strong>
                    <span className="muted">
                      {' '}
                      Entram como receita em Rendimentos. Desmarcado, vira só ajuste.
                    </span>
                  </span>
                </label>
              )}
              <div className="form-actions">
                <button
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={applyAdjust}
                >
                  {canYield && asYield
                    ? `Lançar rendimento de ${money(gain, hidden)}`
                    : `Ajustar para ${money(check.bankBalance, hidden)}`}
                </button>
                <button
                  type="button"
                  className="btn btn--ghost"
                  disabled={busy}
                  onClick={() => setShowAdjust(false)}
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

