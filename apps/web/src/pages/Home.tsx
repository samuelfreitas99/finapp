import { isPastDue, parseISODate } from '@finapp/core';
import {
  AlertTriangle,
  CalendarCheck,
  CreditCard,
  FileUp,
  Landmark,
  Plus,
  Sparkles,
  TrendingDown,
} from 'lucide-react';
import { Link } from 'react-router';
import { useMe } from '../auth/session';
import { CoverageGapsCard } from '../components/CoverageGapsCard';
import { HomeObligations } from '../components/HomeObligations';
import { OnboardingCard } from '../components/OnboardingCard';
import { TopBar } from '../layout/AppLayout';
import { dayLabel, monthLabel } from '../lib/dates';
import { formatDate, money, monthShort } from '../lib/format';
import { useHiddenValues } from '../lib/hidden-values';
import { categoryReportHref, transactionHref } from '../lib/links';
import {
  useAccounts,
  useCards,
  useCatchUp,
  useConsolidated,
  useDashboard,
  useMonthClose,
} from '../lib/queries';
import { errorText } from './transactions/EntryForm';

export function HomePage() {
  const { data: me } = useMe();
  const dash = useDashboard();
  const isMonthCloseWindow = Boolean(
    dash.data?.hasAccounts && Number(dash.data.today.slice(8, 10)) <= 5,
  );
  const monthClose = useMonthClose(undefined, isMonthCloseWindow);
  const catchUp = useCatchUp(Boolean(dash.data?.hasAccounts));
  const accounts = useAccounts();
  const cards = useCards();
  const consolidated = useConsolidated((me?.spaces.length ?? 0) > 1);
  const { hidden } = useHiddenValues();
  const firstName = me?.user.name.split(' ')[0] ?? '';

  if (dash.isPending) {
    return (
      <>
        <TopBar />
        <div className="skeleton" style={{ height: 168 }} />
        <div className="skeleton" style={{ height: 220 }} />
      </>
    );
  }
  if (dash.isError) {
    return (
      <>
        <TopBar />
        <p className="alert alert--error" role="alert">
          {errorText(dash.error)}{' '}
          <button type="button" className="btn btn--ghost" onClick={() => void dash.refetch()}>
            Tentar de novo
          </button>
        </p>
      </>
    );
  }
  const d = dash.data;

  if (!d.hasAccounts) {
    return (
      <>
        <TopBar />
        <h1>Olá, {firstName}</h1>
        <OnboardingCard
          hasAccounts={false}
          fallback={
            <section className="card empty">
              <Landmark size={40} strokeWidth={1.5} aria-hidden="true" />
              <h2>Comece pelas suas contas</h2>
              <p className="muted">
                Cadastre onde seu dinheiro está (conta corrente, carteira, VR...) com o saldo de
                hoje. Depois é só lançar pelo +.
              </p>
              <Link to="/contas/nova" className="btn btn--primary">
                <Plus size={18} aria-hidden="true" />
                Nova conta
              </Link>
            </section>
          }
        />
      </>
    );
  }

  const { month } = parseISODate(d.forecastDate);
  const accountName = new Map((accounts.data ?? []).map((a) => [a.id, a.name]));
  const unpaidCardInvoices = (cards.data ?? []).filter(
    (c) =>
      c.invoiceToPay.remaining > 0 &&
      (c.invoiceToPay.status === 'closed' ||
        c.invoiceToPay.status === 'overdue' ||
        c.invoiceToPay.status === 'partial'),
  );
  const showMonthCloseCard = Boolean(
    isMonthCloseWindow && monthClose.data && !monthClose.data.readyToClose,
  );
  const needsAttention =
    showMonthCloseCard ||
    unpaidCardInvoices.length > 0 ||
    d.overdueCount > 0 ||
    d.coverageGaps.length > 0 ||
    d.overBudget.length > 0 ||
    Boolean(catchUp.data?.needsCatchUp);

  const upcomingItems = [
    ...d.upcoming.map((t) => ({ kind: 'tx' as const, date: t.date, tx: t })),
    ...d.upcomingInvoices.map((inv) => ({ kind: 'invoice' as const, date: inv.dueDate, inv })),
  ]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 10);

  return (
    <>
      <TopBar />

      {/* 1) Saldo · Disponível vs. Guardado · Previsto fim do mês · A pagar no mês */}
      <section className="hero" aria-label="Saldo">
        <span className="hero__label">Saldo nas contas</span>
        <strong className="hero__value num">{money(d.balance, hidden)}</strong>
        {d.reservedBalance !== 0 && (
          <Link to="/contas" className="hero__reserve" aria-label="Ver contas e reservas">
            <span>
              Disponível <strong className="num">{money(d.availableBalance, hidden)}</strong>
            </span>
            <span>
              Guardado <strong className="num">{money(d.reservedBalance, hidden)}</strong>
            </span>
          </Link>
        )}
        <div className="hero__split">
          <div>
            <span>Previsto fim de {monthShort(month)}</span>
            <strong className="num">{money(d.forecastBalance, hidden)}</strong>
          </div>
          <div>
            <span>A pagar no mês</span>
            <strong className="num">{money(d.toPay, hidden)}</strong>
          </div>
        </div>
      </section>

      <section className="home-shortcuts" aria-label="Atalhos rápidos">
        <Link to="/compromissos" className="home-shortcut home-shortcut--featured">
          <span className="home-shortcut__head">
            <CalendarCheck size={18} aria-hidden="true" /> Compromissos do mês
          </span>
          <span className="home-shortcut__hint">Faturas, carnês, dívidas e fixas</span>
        </Link>
        <Link to="/analises" className="home-shortcut">
          <span className="home-shortcut__head">
            <Sparkles size={18} aria-hidden="true" /> Análises e simulador
          </span>
          <span className="home-shortcut__hint">Recorrências, alertas e cenários</span>
        </Link>
        <Link to="/importar" className="home-shortcut">
          <span className="home-shortcut__head">
            <FileUp size={18} aria-hidden="true" /> Importar extrato
          </span>
          <span className="home-shortcut__hint">OFX, CSV, PDF ou print</span>
        </Link>
      </section>

      <OnboardingCard hasAccounts hasImports={d.hasImports} />

      {consolidated.data && (
        <section className="card card--pad stack" aria-labelledby="all-spaces">
          <h2 id="all-spaces">Todos os espaços</h2>
          <dl className="invoice-head__rows">
            {consolidated.data.spaces.map((s) => (
              <div key={s.id}>
                <dt>
                  {s.name}
                  {s.type === 'shared' ? ' (compartilhado)' : ''}
                </dt>
                <dd className="num">{money(s.balance, hidden)}</dd>
              </div>
            ))}
            <div className="month-detail__total">
              <dt>Saldo total</dt>
              <dd className="num">{money(consolidated.data.totals.balance, hidden)}</dd>
            </div>
            <div>
              <dt>Previsto fim de {monthShort(month)}</dt>
              <dd className="num">{money(consolidated.data.totals.forecastBalance, hidden)}</dd>
            </div>
          </dl>
        </section>
      )}

      {/* 2) Precisa da sua atenção */}
      {needsAttention && (
        <section className="stack" aria-labelledby="attention-title">
          <h2 id="attention-title">Precisa da sua atenção</h2>

          {showMonthCloseCard && monthClose.data && (
            <Link to={`/fechamento?mes=${monthClose.data.month}`} className="alert alert--link">
              <CalendarCheck size={18} aria-hidden="true" />
              <span>
                Hora do <strong>fechamento de {monthLabel(monthClose.data.month)}</strong>:{' '}
                {monthClose.data.completedCount} de {monthClose.data.totalCount} passos conferidos.
              </span>
            </Link>
          )}

          {catchUp.data?.needsCatchUp && (
            <div className="card card--pad stack">
              <div>
                <strong>
                  {catchUp.data.appStaleDays >= 15
                    ? `Seu app está há ${catchUp.data.appStaleDays} dias sem atualização`
                    : `${catchUp.data.totalPending} ${catchUp.data.totalPending === 1 ? 'pendência' : 'pendências'} para colocar em dia`}
                </strong>
                <p className="muted">
                  Atualize faturas, extratos e previstos vencidos passo a passo sem perder o fio.
                </p>
              </div>
              <Link to="/em-dia" className="btn btn--primary">
                Colocar em dia (≈{catchUp.data.estimatedMinutes} min)
              </Link>
            </div>
          )}

          {unpaidCardInvoices.map((c) => (
            <Link
              key={`unpaid-${c.id}`}
              to={`/cartoes?cartao=${c.id}&mes=${c.invoiceToPay.referenceMonth}`}
              className="alert alert--link"
            >
              <CreditCard size={18} aria-hidden="true" />
              <span>
                Fatura {c.name} ({monthLabel(c.invoiceToPay.referenceMonth)})
                {c.invoiceToPay.status === 'overdue' ? ' venceu' : ' fechada'}: falta{' '}
                <strong className="num">{money(c.invoiceToPay.remaining, hidden)}</strong>
                {(c.invoiceToPay.thirdPartyAmount ?? 0) > 0
                  ? ` (sua parte ${money(Math.max(0, c.invoiceToPay.total - (c.invoiceToPay.thirdPartyAmount ?? 0)), hidden)} + ${money(c.invoiceToPay.thirdPartyAmount ?? 0, hidden)} de terceiros)`
                  : ''}
                {c.unpaidCount > 1 ? ` (+${c.unpaidCount - 1} em aberto)` : ''}.
              </span>
            </Link>
          ))}

          {d.overdueCount > 0 && (
            <Link to="/lancamentos?atrasados=1" className="alert alert--link">
              <AlertTriangle size={18} aria-hidden="true" />
              {d.overdueCount === 1
                ? '1 lançamento previsto já venceu. Confirme ou ajuste a data.'
                : `${d.overdueCount} lançamentos previstos já venceram. Confirme ou ajuste as datas.`}
            </Link>
          )}

          <CoverageGapsCard gaps={d.coverageGaps} accounts={accounts.data ?? []} today={d.today} />

          {d.overBudget.length > 0 && (
            <Link to="/orcamentos" className="alert alert--link">
              <AlertTriangle size={18} aria-hidden="true" />
              <span>
                {d.overBudget.length === 1
                  ? `Orçamento de ${d.overBudget[0]?.categoryName} passou em ${money(d.overBudget[0]?.overBy ?? 0, hidden)}.`
                  : `${d.overBudget.length} orçamentos passaram do limite neste mês.`}
              </span>
            </Link>
          )}
        </section>
      )}

      {/* 3) Próximos 7 dias */}
      <section className="stack" aria-labelledby="upcoming-title">
        <div className="section-head">
          <h2 id="upcoming-title">Próximos vencimentos</h2>
          <Link to="/compromissos">Compromissos</Link>
        </div>
        {upcomingItems.length === 0 ? (
          <div className="card empty empty--compact">
            <CalendarCheck size={28} strokeWidth={1.5} aria-hidden="true" />
            <p className="muted">Nada previsto para os próximos 7 dias.</p>
          </div>
        ) : (
          <ul className="list card">
            {upcomingItems.map((item) => {
              if (item.kind === 'invoice') {
                const { inv } = item;
                const { day, month: m } = parseISODate(inv.dueDate);
                const late = isPastDue(inv.dueDate, d.today);
                return (
                  <li key={`inv-${inv.cardId}-${inv.referenceMonth}`}>
                    <Link
                      to={`/cartoes?cartao=${inv.cardId}&mes=${inv.referenceMonth}`}
                      className="row-link"
                    >
                      <span className={late ? 'date-tile date-tile--late' : 'date-tile'}>
                        <strong className="num">{String(day).padStart(2, '0')}</strong>
                        <span>{monthShort(m)}</span>
                      </span>
                      <span className="row-link__main">
                        <span className="row-link__title">Fatura {inv.cardName}</span>
                        <span className="row-link__meta">
                          {late ? 'Venceu, ' : `${dayLabel(inv.dueDate, d.today)}, `}
                          fatura de {monthLabel(inv.referenceMonth)}
                        </span>
                      </span>
                      <strong className="num expense">{money(-inv.amount, hidden, true)}</strong>
                    </Link>
                  </li>
                );
              }
              const t = item.tx;
              const { day, month: m } = parseISODate(t.date);
              const late = isPastDue(t.date, d.today);
              const income = t.type === 'income' || t.type === 'transfer_in';
              return (
                <li key={t.id}>
                  <Link to={transactionHref(t)} className="row-link">
                    <span className={late ? 'date-tile date-tile--late' : 'date-tile'}>
                      <strong className="num">{String(day).padStart(2, '0')}</strong>
                      <span>{monthShort(m)}</span>
                    </span>
                    <span className="row-link__main">
                      <span className="row-link__title">{t.description}</span>
                      <span className="row-link__meta">
                        {late ? 'Venceu, ' : `${dayLabel(t.date, d.today)}, `}
                        {accountName.get(t.accountId ?? '') ?? 'conta'}
                      </span>
                    </span>
                    <strong className={`num ${income ? 'income' : 'expense'}`}>
                      {money(income ? t.amount : -t.amount, hidden, true)}
                    </strong>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* 4) Cartões e dívidas */}
      <HomeObligations cards={cards.data ?? []} />

      {/* 5) Gastos do mês por categoria + Entradas/Saídas (mesma regra dos Relatórios) */}
      {d.topCategories.length > 0 && (
        <section className="card card--pad stack" aria-labelledby="top-cats-title">
          <div className="section-head">
            <h2 id="top-cats-title">Gastos de {monthShort(month)} por categoria</h2>
            <Link to="/relatorios">Ver relatório</Link>
          </div>
          <ul className="list">
            {d.topCategories.map((c) => {
              const pct = Math.round(c.share * 100);
              const href = categoryReportHref(c.id, d.month, 'expense');
              const inner = (
                <div className="stack" style={{ width: '100%', gap: 4 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <span>
                      <strong>{c.name}</strong> <span className="muted">({pct}%)</span>
                    </span>
                    <strong className="num">{money(c.amount, hidden)}</strong>
                  </div>
                  <span className="progress" aria-hidden="true">
                    <span
                      className="budget-bar budget-bar--ok"
                      style={{
                        width: `${Math.min(100, pct)}%`,
                        ...(c.color ? { background: c.color } : {}),
                      }}
                    />
                  </span>
                </div>
              );
              return (
                <li key={c.id}>
                  {href ? (
                    <Link to={href} className="row-link">
                      {inner}
                    </Link>
                  ) : (
                    <div className="row-link">{inner}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="month-summary" aria-label={`Receitas e despesas de ${monthShort(month)}`}>
        <div className="card card--pad">
          <span className="muted">Entradas {monthShort(month)}</span>
          <strong className="num income">{money(d.income.settled, hidden, true)}</strong>
          {d.income.planned > 0 && (
            <span className="muted num">+ {money(d.income.planned, hidden)} previsto</span>
          )}
        </div>
        <div className="card card--pad">
          <span className="muted">Saídas {monthShort(month)}</span>
          <strong className="num expense">{money(-d.expense.settled, hidden, true)}</strong>
          {d.expense.planned > 0 && (
            <span className="muted num">+ {money(d.expense.planned, hidden)} previsto</span>
          )}
        </div>
      </section>

      {/* 6) Menor saldo previsto nos próximos 60 dias */}
      <section className="card card--pad" aria-labelledby="lowest-60d-title">
        <Link to="/planejamento" className="row-link" style={{ padding: 0 }}>
          <TrendingDown
            size={20}
            aria-hidden="true"
            className={d.lowestBalance60d.balance < 0 ? 'expense' : 'muted'}
          />
          <span className="row-link__main">
            <span id="lowest-60d-title" className="row-link__title">
              Menor saldo previsto (60 dias)
            </span>
            <span className="row-link__meta">
              Em {formatDate(d.lowestBalance60d.date)} · ver no Planejamento
            </span>
          </span>
          <strong className={`num ${d.lowestBalance60d.balance < 0 ? 'expense' : ''}`}>
            {money(d.lowestBalance60d.balance, hidden)}
          </strong>
        </Link>
      </section>
    </>
  );
}
