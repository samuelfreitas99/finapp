import type { CommitmentItem, CommitmentKind, CommitmentStatus } from '@finapp/shared';
import { AlertTriangle, CalendarCheck, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { monthLabel } from '../../lib/dates';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useAccounts, useCards, useCommitments } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

const KIND_LABELS: Record<CommitmentKind | 'all', string> = {
  all: 'Todos os tipos',
  invoice: 'Faturas',
  installment: 'Carnês',
  debt: 'Dívidas',
  recurrence: 'Fixas',
  other: 'Outras',
};

const STATUS_LABELS: Record<CommitmentStatus | 'all', string> = {
  all: 'Todas situações',
  overdue: 'Atrasados',
  upcoming: 'A vencer',
  paid: 'Pagos',
};

function commitmentHref(item: CommitmentItem): string {
  if (item.cardId && item.invoiceMonth) {
    return `/cartoes?cartao=${item.cardId}&mes=${item.invoiceMonth}`;
  }
  if (item.debtId) return `/dividas/${item.debtId}`;
  if (item.installmentPlanId) return `/parcelamentos/${item.installmentPlanId}`;
  if (item.transactionId) return `/lancamentos/${item.transactionId}`;
  return '/lancamentos';
}

function CommitmentRow({ item }: { item: CommitmentItem }) {
  const { hidden } = useHiddenValues();
  const statusTag =
    item.status === 'overdue' ? 'Atrasado' : item.status === 'paid' ? 'Pago' : 'A vencer';
  const origin = item.cardName ?? item.accountName ?? '';
  const thirdParty = item.kind === 'invoice' ? (item.thirdPartyAmount ?? 0) : 0;
  const myPart = Math.max(0, item.amount - thirdParty);
  return (
    <li style={{ display: 'flex', flexDirection: 'column' }}>
      <Link to={commitmentHref(item)} className="row-link">
        <span className="row-link__main">
          <span className="row-link__title">{item.description}</span>
          <span className="row-link__meta">
            {formatDate(item.date)} · {KIND_LABELS[item.kind]}
            {origin ? ` · ${origin}` : ''} ·{' '}
            <span className={item.status === 'overdue' ? 'expense' : ''}>{statusTag}</span>
            {thirdParty > 0
              ? ` · sua parte ${money(myPart, hidden)} + ${money(thirdParty, hidden)} de terceiros`
              : ''}
          </span>
        </span>
        <span className="row-link__value">
          <strong className={`num ${item.status === 'paid' ? 'muted' : 'expense'}`}>
            {money(item.status === 'paid' ? item.amount : item.remaining, hidden)}
          </strong>
          {item.status !== 'paid' && item.remaining !== item.amount && (
            <span className="row-link__meta num">de {money(item.amount, hidden)}</span>
          )}
        </span>
        <ChevronRight size={18} aria-hidden="true" className="muted" />
      </Link>
      {item.kind === 'invoice' && item.installments.length > 0 && (
        <details style={{ padding: '0 16px 10px' }}>
          <summary className="muted">
            {item.installments.length} {item.installments.length === 1 ? 'parcela' : 'parcelas'}{' '}
            nesta fatura
          </summary>
          <ul className="list" style={{ marginTop: 6 }}>
            {item.installments.map((inst, idx) => (
              <li key={`${item.id}-i-${idx}`} className="row-link" style={{ padding: '4px 0' }}>
                <span className="row-link__main">
                  {inst.planId ? (
                    <Link to={`/parcelamentos/${inst.planId}`}>{inst.description}</Link>
                  ) : (
                    <span>{inst.description}</span>
                  )}
                </span>
                <span className="num muted">{money(inst.amount, hidden)}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
}

/** Compromissos a pagar agrupados por mês com filtros (14.2). */
export function CommitmentsPage() {
  const { hidden } = useHiddenValues();
  const data = useCommitments();
  const accounts = useAccounts();
  const cards = useCards();

  const [monthFilter, setMonthFilter] = useState<string>('all');
  const [kindFilter, setKindFilter] = useState<CommitmentKind | 'all'>('all');
  const [statusFilter, setStatusFilter] = useState<CommitmentStatus | 'all'>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');

  const matches = useMemo(() => {
    return (item: CommitmentItem) => {
      if (kindFilter !== 'all' && item.kind !== kindFilter) return false;
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (sourceFilter.startsWith('card:') && item.cardId !== sourceFilter.slice(5)) return false;
      if (sourceFilter.startsWith('acc:') && item.accountId !== sourceFilter.slice(4)) return false;
      return true;
    };
  }, [kindFilter, statusFilter, sourceFilter]);

  const overdue = useMemo(
    () => (data.data?.overdue ?? []).filter(matches),
    [data.data?.overdue, matches],
  );
  const months = useMemo(
    () =>
      (data.data?.months ?? [])
        .filter((m) => monthFilter === 'all' || m.month === monthFilter)
        .map((m) => {
          const items = m.items.filter(matches);
          const total = items.reduce((s, i) => s + i.amount, 0);
          const remaining = items.reduce((s, i) => s + i.remaining, 0);
          return { ...m, items, total, remaining, paid: Math.max(0, total - remaining) };
        })
        .filter((m) => m.items.length > 0),
    [data.data?.months, monthFilter, matches],
  );

  return (
    <>
      <PageHeader title="Compromissos" back="/mais" />
      <p className="muted">
        Faturas (com as parcelas dentro), carnês, parcelas de dívida e contas fixas agrupados por
        mês.
      </p>

      {data.isPending && <div className="skeleton" style={{ height: 240 }} />}
      {data.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(data.error)}
        </p>
      )}

      {data.isSuccess && (
        <>
          <section className="card card--pad stack" aria-label="Filtros">
            <div className="chips" role="group" aria-label="Filtrar por tipo">
              {(['all', 'invoice', 'installment', 'debt', 'recurrence', 'other'] as const).map(
                (k) => (
                  <button
                    key={k}
                    type="button"
                    className="chip"
                    aria-pressed={kindFilter === k}
                    onClick={() => setKindFilter(k)}
                  >
                    {KIND_LABELS[k]}
                  </button>
                ),
              )}
            </div>
            <div className="chips" role="group" aria-label="Filtrar por situação">
              {(['all', 'overdue', 'upcoming', 'paid'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  className="chip"
                  aria-pressed={statusFilter === s}
                  onClick={() => setStatusFilter(s)}
                >
                  {STATUS_LABELS[s]}
                </button>
              ))}
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="cm-month">Mês</label>
                <SelectMenu
                  id="cm-month"
                  ariaLabel="Filtrar por mês"
                  title="Mês"
                  value={monthFilter}
                  onChange={setMonthFilter}
                  options={[
                    { value: 'all', label: 'Todos os meses' },
                    ...(data.data.months ?? []).map((m) => ({
                      value: m.month,
                      label: monthLabel(m.month),
                    })),
                  ]}
                />
              </div>
              <div className="field">
                <label htmlFor="cm-source">Conta ou cartão</label>
                <SelectMenu
                  id="cm-source"
                  ariaLabel="Filtrar por conta ou cartão"
                  title="Conta ou cartão"
                  value={sourceFilter}
                  onChange={setSourceFilter}
                  options={[
                    { value: 'all', label: 'Todas as contas e cartões' },
                    ...(cards.data ?? []).map((c) => ({
                      value: `card:${c.id}`,
                      label: c.name,
                      group: 'Cartões',
                    })),
                    ...(accounts.data ?? []).map((a) => ({
                      value: `acc:${a.id}`,
                      label: a.name,
                      group: 'Contas',
                    })),
                  ]}
                />
              </div>
            </div>
          </section>

          {overdue.length > 0 && statusFilter !== 'paid' && statusFilter !== 'upcoming' && (
            <section className="stack" aria-labelledby="cm-overdue">
              <div className="section-head">
                <h2 id="cm-overdue" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={18} aria-hidden="true" className="expense" />
                  Atrasados ({overdue.length})
                </h2>
                <strong className="num expense">
                  {money(
                    overdue.reduce((s, i) => s + i.remaining, 0),
                    hidden,
                  )}
                </strong>
              </div>
              <ul className="list card">
                {overdue.map((item) => (
                  <CommitmentRow key={`ov-${item.id}`} item={item} />
                ))}
              </ul>
            </section>
          )}

          {months.length === 0 ? (
            <div className="card empty empty--compact">
              <CalendarCheck size={28} aria-hidden="true" />
              <p className="muted">Nenhum compromisso encontrado com esses filtros.</p>
            </div>
          ) : (
            months.map((m) => (
              <section key={m.month} className="stack" aria-labelledby={`cm-${m.month}`}>
                <div className="section-head">
                  <h2 id={`cm-${m.month}`}>{monthLabel(m.month)}</h2>
                  <span className="muted num">
                    Total {money(m.total, hidden)}
                    {m.remaining > 0 ? ` · falta ${money(m.remaining, hidden)}` : ' · tudo pago'}
                  </span>
                </div>
                <ul className="list card">
                  {m.items.map((item) => (
                    <CommitmentRow key={item.id} item={item} />
                  ))}
                </ul>
              </section>
            ))
          )}
        </>
      )}
    </>
  );
}
