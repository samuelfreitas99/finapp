import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { currentMonth, monthLabel } from '../../lib/dates';
import { money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useAccounts, useCards, useInstallmentPlans } from '../../lib/queries';
import { PlanList } from './PlanList';

type StatusTab = 'active' | 'ending' | 'finished' | 'cancelled';
type SortBy = 'default' | 'ending_first' | 'highest';

/** Todos os parcelamentos: no cartão e carnês/boletos nas contas (RN 5.6, 14.2). */
export function PlansPage() {
  const { hidden } = useHiddenValues();
  const [tab, setTab] = useState<StatusTab>('active');
  const [showCancelled, setShowCancelled] = useState(false);
  const [source, setSource] = useState<string>('all');
  const [sortBy, setSortBy] = useState<SortBy>('default');

  const apiStatus = tab === 'ending' ? 'active' : tab;
  const plans = useInstallmentPlans({ status: apiStatus });
  const activePlans = useInstallmentPlans({ status: 'active' });
  const cards = useCards();
  const accounts = useAccounts();

  const thisMonth = currentMonth();
  const monthlyParcelSum = useMemo(() => {
    let sum = 0;
    for (const p of activePlans.data ?? []) {
      if (!p.next) continue;
      const m = p.next.invoiceMonth ?? p.next.date.slice(0, 7);
      if (m <= thisMonth) sum += p.next.amount;
    }
    return sum;
  }, [activePlans.data, thisMonth]);

  const filtered = useMemo(() => {
    const base = (plans.data ?? []).filter((p) => {
      if (tab === 'ending' && p.summary.remainingCount > 2) return false;
      if (source.startsWith('card:') && p.cardId !== source.slice(5)) return false;
      if (source.startsWith('acc:') && p.accountId !== source.slice(4)) return false;
      return true;
    });
    if (sortBy === 'ending_first') {
      return [...base].sort((a, b) => a.summary.remainingCount - b.summary.remainingCount);
    }
    if (sortBy === 'highest') {
      return [...base].sort((a, b) => (b.next?.amount ?? 0) - (a.next?.amount ?? 0));
    }
    return base;
  }, [plans.data, tab, source, sortBy]);

  return (
    <>
      <PageHeader
        title="Parcelamentos"
        back="/mais"
        action={
          <Link to="/lancar?parcelado=andamento" className="btn btn--primary">
            <Plus size={18} aria-hidden="true" />
            Já estou pagando
          </Link>
        }
      />

      {monthlyParcelSum > 0 && (
        <section className="card card--pad" aria-label="Resumo mensal de parcelas">
          <p>
            Em <strong>{monthLabel(thisMonth)}</strong> você paga{' '}
            <strong className="num">{money(monthlyParcelSum, hidden)}</strong> de parcelas ativas.
          </p>
        </section>
      )}

      <p className="muted">
        Compra nova parcelada: use o + e toque em &quot;Parcelar&quot;. Compra antiga que você ainda
        está pagando: toque em &quot;Já estou pagando&quot; e escolha em qual fatura está a parcela.
      </p>

      <div className="chips" role="group" aria-label="Situação">
        {(
          [
            { value: 'active', label: 'Ativos' },
            { value: 'ending', label: 'Terminando (≤2)' },
            { value: 'finished', label: 'Quitados' },
          ] as const
        ).map((t) => (
          <button
            key={t.value}
            type="button"
            className="chip"
            aria-pressed={tab === t.value}
            onClick={() => setTab(t.value)}
          >
            {t.label}
          </button>
        ))}
        {showCancelled && (
          <button
            type="button"
            className="chip"
            aria-pressed={tab === 'cancelled'}
            onClick={() => setTab('cancelled')}
          >
            Cancelados
          </button>
        )}
      </div>

      <div className="field-row">
        <div className="field">
          <label htmlFor="pl-source">Cartão ou conta</label>
          <select
            id="pl-source"
            className="input"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          >
            <option value="all">Todos</option>
            {(cards.data ?? []).length > 0 && (
              <optgroup label="Cartões">
                {(cards.data ?? []).map((c) => (
                  <option key={c.id} value={`card:${c.id}`}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
            )}
            {(accounts.data ?? []).length > 0 && (
              <optgroup label="Contas (carnês)">
                {(accounts.data ?? []).map((a) => (
                  <option key={a.id} value={`acc:${a.id}`}>
                    {a.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div className="field">
          <label htmlFor="pl-sort">Ordenar por</label>
          <select
            id="pl-sort"
            className="input"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortBy)}
          >
            <option value="default">Padrão</option>
            <option value="ending_first">Termina primeiro</option>
            <option value="highest">Maior parcela</option>
          </select>
        </div>
      </div>

      <PlanList plans={filtered} pending={plans.isPending} />

      {!showCancelled && (
        <div>
          <button
            type="button"
            className="btn btn--ghost"
            onClick={() => {
              setShowCancelled(true);
              setTab('cancelled');
            }}
          >
            Mostrar cancelados
          </button>
        </div>
      )}
    </>
  );
}
