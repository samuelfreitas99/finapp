import { todayIn } from '@finapp/core';
import type { Account } from '@finapp/shared';
import { ChevronRight, FileUp, Landmark, PiggyBank, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { ACCOUNT_TYPE_META } from '../../lib/accounts';
import { money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useAccounts, useCreateTransfer } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

function PocketMoveForm({
  parent,
  pocket,
  direction,
  onClose,
}: {
  parent: Account;
  pocket: Account;
  direction: 'deposit' | 'withdraw';
  onClose: () => void;
}) {
  const toast = useToast();
  const transfer = useCreateTransfer();
  const [amount, setAmount] = useState(0);
  const [date, setDate] = useState(todayIn());

  const submit = () => {
    if (amount <= 0) return;
    const fromAccountId = direction === 'deposit' ? parent.id : pocket.id;
    const toAccountId = direction === 'deposit' ? pocket.id : parent.id;
    transfer.mutate(
      {
        fromAccountId,
        toAccountId,
        amount,
        date,
        status: 'settled',
        description:
          direction === 'deposit' ? `Guardar em ${pocket.name}` : `Resgatar de ${pocket.name}`,
      },
      {
        onSuccess: () => {
          toast({
            text:
              direction === 'deposit'
                ? `${money(amount)} guardados em "${pocket.name}".`
                : `${money(amount)} resgatados de "${pocket.name}".`,
          });
          onClose();
        },
      },
    );
  };

  return (
    <div className="card card--pad form" style={{ marginTop: 8 }}>
      <strong>
        {direction === 'deposit'
          ? `Guardar de ${parent.name} → ${pocket.name}`
          : `Resgatar de ${pocket.name} → ${parent.name}`}
      </strong>
      {transfer.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(transfer.error)}
        </p>
      )}
      <div className="field-row">
        <div className="field">
          <label htmlFor={`pm-amt-${pocket.id}`}>Valor</label>
          <MoneyInput id={`pm-amt-${pocket.id}`} value={amount} onChange={setAmount} autoFocus />
        </div>
        <div className="field">
          <label htmlFor={`pm-dt-${pocket.id}`}>Data</label>
          <input
            id={`pm-dt-${pocket.id}`}
            type="date"
            className="input"
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </div>
      </div>
      <div className="form-actions">
        <button
          type="button"
          className="btn btn--primary"
          disabled={transfer.isPending || amount <= 0}
          onClick={submit}
        >
          {transfer.isPending ? 'Transferindo…' : direction === 'deposit' ? 'Guardar' : 'Resgatar'}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onClose}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

export function AccountsPage() {
  const [showArchived, setShowArchived] = useState(false);
  const [moving, setMoving] = useState<{
    parentId: string;
    pocketId: string;
    direction: 'deposit' | 'withdraw';
  } | null>(null);
  const accounts = useAccounts({ includeArchived: showArchived });
  const { hidden } = useHiddenValues();
  const items = accounts.data ?? [];
  const active = items.filter((a) => !a.archived);
  const total = active.filter((a) => a.includeInTotals).reduce((s, a) => s + a.balance, 0);
  const reserved = active
    .filter((a) => a.includeInTotals && (a.isReserve || a.parentAccountId !== null))
    .reduce((s, a) => s + a.balance, 0);
  const available = total - reserved;
  const forecast = active
    .filter((a) => a.includeInTotals)
    .reduce((s, a) => s + a.forecastBalance, 0);

  const byId = new Map(items.map((a) => [a.id, a]));
  const topLevel = items.filter((a) => !a.parentAccountId || !byId.has(a.parentAccountId));
  const pocketsOf = (parentId: string) => items.filter((a) => a.parentAccountId === parentId);

  return (
    <>
      <PageHeader
        title="Contas"
        back="/mais"
        action={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Link to="/importar?retorno=/contas" className="btn btn--ghost">
              <FileUp size={18} aria-hidden="true" />
              Importar
            </Link>
            <Link to="/contas/nova" className="btn btn--primary">
              <Plus size={18} aria-hidden="true" />
              Nova conta
            </Link>
          </div>
        }
      />

      {accounts.isPending && <div className="skeleton" style={{ height: 240 }} />}

      {accounts.isError && (
        <div className="alert alert--error" role="alert">
          Não foi possível carregar as contas.{' '}
          <button type="button" className="btn btn--ghost" onClick={() => void accounts.refetch()}>
            Tentar de novo
          </button>
        </div>
      )}

      {accounts.isSuccess && active.length === 0 && !showArchived && (
        <section className="card empty">
          <Landmark size={40} strokeWidth={1.5} aria-hidden="true" />
          <h2>Cadastre sua primeira conta</h2>
          <p className="muted">
            Conta corrente, poupança, dinheiro, VR/VA... Informe o saldo de hoje e o FinApp calcula
            o resto a partir dos lançamentos.
          </p>
          <Link to="/contas/nova" className="btn btn--primary">
            <Plus size={18} aria-hidden="true" />
            Nova conta
          </Link>
        </section>
      )}

      {active.length > 0 && (
        <section className="totals card card--pad" aria-label="Total das contas">
          <div>
            <span className="muted">Saldo nas contas</span>
            <strong className="num totals__value">{money(total, hidden)}</strong>
            {reserved !== 0 && (
              <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                Disponível {money(available, hidden)} · Guardado {money(reserved, hidden)}
              </span>
            )}
          </div>
          <div>
            <span className="muted">Previsto no fim do mês</span>
            <strong className="num">{money(forecast, hidden)}</strong>
          </div>
        </section>
      )}

      {topLevel.length > 0 && (
        <ul className="list card">
          {topLevel.map((a) => {
            const meta = ACCOUNT_TYPE_META[a.type];
            const Icon = meta.icon;
            const pockets = pocketsOf(a.id);
            const hasPockets = pockets.length > 0;
            return (
              <li key={a.id} style={{ display: 'flex', flexDirection: 'column' }}>
                <Link to={`/contas/${a.id}`} className="row-link">
                  <span
                    className="avatar"
                    style={{ background: a.color ?? 'var(--primary)' }}
                    aria-hidden="true"
                  >
                    <Icon size={20} />
                  </span>
                  <span className="row-link__main">
                    <span className="row-link__title">{a.name}</span>
                    <span className="row-link__meta">
                      {hasPockets
                        ? `Disponível ${money(a.balance, hidden)} · Guardado ${money(a.reservedBalance, hidden)}`
                        : meta.label}
                      {!a.archived && !a.includeInTotals
                        ? ' · Fora do resumo'
                        : !a.archived && a.isReserve
                          ? ' · Reserva'
                          : !a.archived && a.passThrough
                            ? ' · Passagem'
                            : ''}
                      {a.archived ? ', arquivada' : ''}
                    </span>
                  </span>
                  <span className="row-link__value">
                    <strong
                      className={`num ${(hasPockets ? a.totalBalance : a.balance) < 0 ? 'expense' : ''}`}
                    >
                      {money(hasPockets ? a.totalBalance : a.balance, hidden)}
                    </strong>
                    {a.forecastBalance !== a.balance && !hasPockets && (
                      <span className="row-link__meta num">
                        prev. {money(a.forecastBalance, hidden)}
                      </span>
                    )}
                  </span>
                  <ChevronRight size={18} aria-hidden="true" className="muted" />
                </Link>

                {(hasPockets || !a.archived) && (
                  <div className="account-pockets">
                    {pockets.map((p) => (
                      <div key={p.id} className="stack" style={{ gap: 4 }}>
                        <div className="account-pocket__row">
                          <Link
                            to={`/contas/${p.id}`}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              textDecoration: 'none',
                              color: 'inherit',
                            }}
                          >
                            <PiggyBank size={16} aria-hidden="true" className="muted" />
                            <span>
                              {p.name}
                              {p.archived ? ' (arquivada)' : ''}
                            </span>
                          </Link>
                          <div className="account-pocket__actions">
                            <strong className="num">{money(p.balance, hidden)}</strong>
                            {!a.archived && !p.archived && (
                              <>
                                <button
                                  type="button"
                                  className="btn btn--ghost"
                                  onClick={() =>
                                    setMoving({
                                      parentId: a.id,
                                      pocketId: p.id,
                                      direction: 'deposit',
                                    })
                                  }
                                >
                                  Guardar
                                </button>
                                <button
                                  type="button"
                                  className="btn btn--ghost"
                                  onClick={() =>
                                    setMoving({
                                      parentId: a.id,
                                      pocketId: p.id,
                                      direction: 'withdraw',
                                    })
                                  }
                                >
                                  Resgatar
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                        {moving?.pocketId === p.id && moving.parentId === a.id && (
                          <PocketMoveForm
                            parent={a}
                            pocket={p}
                            direction={moving.direction}
                            onClose={() => setMoving(null)}
                          />
                        )}
                      </div>
                    ))}
                    {!a.archived && (
                      <div>
                        <Link to={`/contas/nova?mae=${a.id}`} className="btn btn--ghost">
                          <Plus size={14} aria-hidden="true" />
                          Nova caixinha
                        </Link>
                      </div>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {accounts.isSuccess && (
        <button
          type="button"
          className="btn btn--ghost"
          aria-pressed={showArchived}
          onClick={() => setShowArchived((v) => !v)}
        >
          {showArchived ? 'Esconder arquivadas' : 'Mostrar arquivadas'}
        </button>
      )}
    </>
  );
}
