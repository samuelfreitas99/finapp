import { addYearMonths } from '@finapp/core';
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { monthLabel } from '../../lib/dates';
import { money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useMonthClose } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

/** Ritual guiado "Fechamento do Mês" em 4 passos (22.2 #5). */
export function MonthClosePage() {
  const [params, setParams] = useSearchParams();
  const initialMonth = params.get('mes') ?? undefined;
  const [month, setMonth] = useState<string | undefined>(initialMonth);
  const { hidden } = useHiddenValues();
  const report = useMonthClose(month);
  const data = report.data;
  const activeMonth = data?.month ?? month;

  const shiftMonth = (delta: number) => {
    if (!activeMonth) return;
    const next = addYearMonths(activeMonth, delta);
    setMonth(next);
    setParams({ mes: next }, { replace: true });
  };

  const pct = data ? Math.round((data.completedCount / data.totalCount) * 100) : 0;

  return (
    <>
      <PageHeader title="Fechamento do mês" back="/mais" />
      <p className="muted">
        Um checklist rápido de 3 minutos para conferir se o mês fechou redondo antes de seguir para
        o próximo.
      </p>

      {activeMonth && (
        <div className="month-nav" role="group" aria-label="Mês">
          <button
            type="button"
            className="icon-btn"
            aria-label="Mês anterior"
            onClick={() => shiftMonth(-1)}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <span className="month-nav__label" aria-live="polite">
            {monthLabel(activeMonth)}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Próximo mês"
            onClick={() => shiftMonth(1)}
          >
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
      )}

      {report.isPending && <div className="skeleton" style={{ height: 240 }} />}
      {report.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(report.error)}
        </p>
      )}

      {data && (
        <>
          <section className="card card--pad stack">
            <div className="section-head">
              <h2>
                {data.readyToClose
                  ? 'Mês pronto para encerrar!'
                  : `${data.completedCount} de ${data.totalCount} passos conferidos`}
              </h2>
              {data.readyToClose && (
                <CheckCircle2 size={22} className="income" aria-hidden="true" />
              )}
            </div>
            <span
              className="progress progress--large"
              role="progressbar"
              aria-label="Progresso do fechamento"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={pct}
            >
              <span className="budget-bar budget-bar--ok" style={{ width: `${pct}%` }} />
            </span>
            <dl className="invoice-head__rows">
              <div>
                <dt>Entradas em {monthLabel(data.month)}</dt>
                <dd className="num income">{money(data.summary.income, hidden)}</dd>
              </div>
              <div>
                <dt>Saídas em {monthLabel(data.month)}</dt>
                <dd className="num expense">{money(data.summary.expense, hidden)}</dd>
              </div>
              <div className="month-detail__total">
                <dt>Resultado do mês</dt>
                <dd className={`num ${data.summary.balance < 0 ? 'expense' : 'income'}`}>
                  {money(data.summary.balance, hidden, true)}
                  {data.summary.savingsRate !== null
                    ? ` (${Math.round(data.summary.savingsRate * 100)}%)`
                    : ''}
                </dd>
              </div>
            </dl>
          </section>

          <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
            {data.steps.map((step) => (
              <li key={step.id} className="card card--pad stack">
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                    {step.status === 'done' ? (
                      <CheckCircle2
                        size={20}
                        className="income"
                        style={{ flexShrink: 0, marginTop: 2 }}
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle
                        size={20}
                        style={{ flexShrink: 0, marginTop: 2, color: 'var(--warning-text)' }}
                        aria-hidden="true"
                      />
                    )}
                    <div>
                      <strong>{step.title}</strong>
                      <p className="muted">{step.summary}</p>
                    </div>
                  </div>
                  <Link
                    to={step.actionHref}
                    className={step.status === 'done' ? 'btn btn--ghost' : 'btn btn--primary'}
                  >
                    {step.actionLabel}
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
