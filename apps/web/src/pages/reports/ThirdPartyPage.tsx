import { Handshake } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useThirdPartySummary } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

type Filter = 'all' | 'receivable' | 'payable' | 'settled';

/** Painel consolidado de valores de terceiros em trânsito por pessoa (22.2 #1). */
export function ThirdPartyPage() {
  const { hidden } = useHiddenValues();
  const summary = useThirdPartySummary();
  const [filter, setFilter] = useState<Filter>('all');

  const groups = useMemo(() => {
    const all = summary.data?.groups ?? [];
    if (filter === 'receivable') return all.filter((g) => g.net < 0);
    if (filter === 'payable') return all.filter((g) => g.net > 0);
    if (filter === 'settled') return all.filter((g) => g.net === 0);
    return all;
  }, [summary.data?.groups, filter]);

  const data = summary.data;

  return (
    <>
      <PageHeader title="Terceiros em trânsito" back="/mais" />
      <p className="muted">
        Acompanhe compras feitas para outras pessoas e valores enviados para você pagar contas —
        tudo fora das suas receitas e despesas.
      </p>

      {summary.isPending && <div className="skeleton" style={{ height: 220 }} />}
      {summary.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(summary.error)}
        </p>
      )}

      {data && (
        <>
          <section className="stat-row" aria-label="Resumo de terceiros">
            <div className="card card--pad stat">
              <span className="muted">A receber</span>
              <strong className="num income">{money(data.pendingReceivable, hidden)}</strong>
            </div>
            <div className="card card--pad stat">
              <span className="muted">A repassar</span>
              <strong className="num expense">{money(data.pendingPayable, hidden)}</strong>
            </div>
            <div className="card card--pad stat">
              <span className="muted">Saldo líquido</span>
              <strong
                className={`num ${data.netBalance < 0 ? 'income' : data.netBalance > 0 ? 'expense' : ''}`}
              >
                {money(data.netBalance, hidden, true)}
              </strong>
            </div>
          </section>

          <div className="chips" role="group" aria-label="Filtrar por situação">
            {(
              [
                { id: 'all', label: `Todos (${data.groups.length})` },
                {
                  id: 'receivable',
                  label: `A receber (${data.groups.filter((g) => g.net < 0).length})`,
                },
                {
                  id: 'payable',
                  label: `A repassar (${data.groups.filter((g) => g.net > 0).length})`,
                },
                {
                  id: 'settled',
                  label: `Quitados (${data.groups.filter((g) => g.net === 0).length})`,
                },
              ] as const
            ).map((c) => (
              <button
                key={c.id}
                type="button"
                className="chip"
                aria-pressed={filter === c.id}
                onClick={() => setFilter(c.id)}
              >
                {c.label}
              </button>
            ))}
          </div>

          {groups.length === 0 ? (
            <section className="card empty">
              <Handshake size={40} strokeWidth={1.5} aria-hidden="true" />
              <h2>Nada por aqui</h2>
              <p className="muted">
                Marque compras ou recebimentos como &ldquo;Valor de terceiro&rdquo; ao lançar ou
                importar extratos.
              </p>
              <Link to="/lancamentos?especial=third_party" className="btn">
                Ver lançamentos de terceiros
              </Link>
            </section>
          ) : (
            <div className="stack">
              {groups.map((g) => {
                const statusText =
                  g.net < 0
                    ? `Te devem ${money(-g.net, hidden)}`
                    : g.net > 0
                      ? `Você tem a repassar ${money(g.net, hidden)}`
                      : 'Quitado';
                return (
                  <details key={g.key} className="card card--pad" open={g.net !== 0}>
                    <summary
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        cursor: 'pointer',
                        alignItems: 'center',
                        flexWrap: 'wrap',
                      }}
                    >
                      <span>
                        <strong>{g.label}</strong>
                        <span className="muted" style={{ display: 'block', fontSize: 13 }}>
                          Pago: {money(g.paid, hidden)} · Recebido: {money(g.received, hidden)}
                        </span>
                      </span>
                      <strong
                        className={`num ${g.net < 0 ? 'income' : g.net > 0 ? 'expense' : 'muted'}`}
                      >
                        {statusText}
                      </strong>
                    </summary>
                    <ul className="list" style={{ marginTop: 10 }}>
                      {g.entries.map((e) => (
                        <li key={e.id}>
                          <Link to={`/lancamentos/${e.id}`} className="row-link">
                            <span className="row-link__main">
                              <span className="row-link__title">{e.description}</span>
                              <span className="row-link__meta">
                                {formatDate(e.date)}
                                {e.cardName
                                  ? ` · ${e.cardName}`
                                  : e.accountName
                                    ? ` · ${e.accountName}`
                                    : ''}
                              </span>
                            </span>
                            <strong className={`num ${e.type === 'income' ? 'income' : 'expense'}`}>
                              {money(e.type === 'income' ? e.amount : -e.amount, hidden, true)}
                            </strong>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </details>
                );
              })}
            </div>
          )}

          <div>
            <Link to="/lancamentos?especial=third_party" className="btn btn--ghost">
              Abrir todos em Lançamentos
            </Link>
          </div>
        </>
      )}
    </>
  );
}
