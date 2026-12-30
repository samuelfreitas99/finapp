import { parseYearMonth } from '@finapp/core';
import type { ProjectionMonthDto } from '@finapp/shared';
import { AlertTriangle, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { BarChart } from '../../components/BarChart';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { api, spacePath } from '../../lib/api';
import { monthLabel } from '../../lib/dates';
import { compactBRL, formatDate, money, monthShort } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { projectionItemHref } from '../../lib/links';
import { useProjection, useProjectionMonth, useSpaceId } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

interface ProjectionReview {
  source: 'ai' | 'deterministic';
  summary: string;
  lowestMonth: { month: string; closingBalance: number };
  negativeMonths: { month: string; closingBalance: number }[];
  breakdown: { invoices: number; fixed: number; debts: number; other: number };
}

const RANGES = [6, 12, 24] as const;

const outflow = (m: ProjectionMonthDto) => m.committed + m.otherExpenses;
const shortMonth = (ym: string) => monthShort(parseYearMonth(ym).month);

function MonthDetail({
  m,
  opts,
}: {
  m: ProjectionMonthDto;
  opts: { includeCardAverage: boolean; propertyWorstCase: boolean };
}) {
  const { hidden } = useHiddenValues();
  const detail = useProjectionMonth(m.month, opts);
  const rows: [string, number, string?][] = [
    ['Saldo no início', m.openingBalance],
    ['Receitas', m.income, 'income'],
    ['Despesas fixas', -m.fixedExpenses],
    ['Faturas de cartão', -m.invoices],
    ['Parcelas', -m.debts],
    ['Outras despesas', -m.otherExpenses],
  ];
  return (
    <section
      className="card card--pad month-detail stack"
      aria-label={`Detalhe de ${monthLabel(m.month)}`}
    >
      <h3>{monthLabel(m.month)}</h3>
      <dl className="invoice-head__rows">
        {rows
          .filter(([, v], i) => i === 0 || v !== 0)
          .map(([label, v, tone]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd className={`num ${tone ?? ''}`}>
                {money(v, hidden, label !== 'Saldo no início')}
              </dd>
            </div>
          ))}
        <div className="month-detail__total">
          <dt>Saldo no fim</dt>
          <dd className={`num ${m.negative ? 'expense' : ''}`}>
            {money(m.closingBalance, hidden)}
          </dd>
        </div>
        <div>
          <dt>Livre no mês (receitas − comprometido)</dt>
          <dd className="num">{money(m.free, hidden, true)}</dd>
        </div>
        {m.overdue > 0 && (
          <div>
            <dt>Já vencidos e não confirmados</dt>
            <dd className="num expense">{money(-m.overdue, hidden, true)}</dd>
          </div>
        )}
      </dl>
      {detail.data && detail.data.items.length > 0 && (
        <div className="stack">
          <h4>Itens previstos</h4>
          <ul className="list">
            {detail.data.items.map((item) => {
              const income = item.kind === 'income';
              return (
                <li key={item.id}>
                  <Link to={projectionItemHref(item)} className="row-link">
                    <span className="row-link__main">
                      <span className="row-link__title">{item.description}</span>
                      <span className="row-link__meta">
                        {formatDate(item.date)}
                        {item.overdue && <span className="pill pill--overdue">Vencido</span>}
                        {item.estimated && <span className="pill">Estimado</span>}
                      </span>
                    </span>
                    <strong className={`num ${income ? 'income' : 'expense'}`}>
                      {money(income ? item.amount : -item.amount, hidden, true)}
                    </strong>
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Projeção dos próximos meses (RN 7). Gráficos pela skill dataviz. */
export function PlanningPage() {
  const [months, setMonths] = useState<(typeof RANGES)[number]>(12);
  const [includeCardAverage, setIncludeCardAverage] = useState(true);
  const [propertyWorstCase, setPropertyWorstCase] = useState(false);
  const opts = { includeCardAverage, propertyWorstCase };
  const projection = useProjection(months, opts);
  const { hidden } = useHiddenValues();
  const spaceId = useSpaceId();
  const toast = useToast();
  const [selected, setSelected] = useState<string | null>(null);
  const [review, setReview] = useState<ProjectionReview | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);

  const loadReview = async () => {
    setReviewBusy(true);
    try {
      const qs = new URLSearchParams();
      if (includeCardAverage) qs.set('includeCardAverage', '1');
      if (propertyWorstCase) qs.set('propertyWorstCase', '1');
      const res = await api<ProjectionReview>(
        spacePath(spaceId, `/projection/ai-review?${qs.toString()}`),
      );
      setReview(res);
    } catch (err) {
      toast({ text: errorText(err) });
    } finally {
      setReviewBusy(false);
    }
  };

  const data = projection.data?.months ?? [];
  const sel = data.find((m) => m.month === selected) ?? data[0];
  const lowest = data.reduce<ProjectionMonthDto | undefined>(
    (low, m) => (!low || m.closingBalance < low.closingBalance ? m : low),
    undefined,
  );
  const negatives = data.filter((m) => m.negative);
  const firstOverdue = data[0]?.overdue ?? 0;
  const fmt = (v: number) => (hidden ? '' : compactBRL(v));

  return (
    <>
      <PageHeader title="Planejamento" back="/mais" />
      <div className="segmented" role="group" aria-label="Período">
        {RANGES.map((r) => (
          <button key={r} type="button" aria-pressed={months === r} onClick={() => setMonths(r)}>
            {r} meses
          </button>
        ))}
      </div>

      {projection.data && (
        <section className="card card--pad stack" aria-label="Opções da projeção">
          <label className="toggle">
            <input
              type="checkbox"
              checked={includeCardAverage}
              onChange={(e) => setIncludeCardAverage(e.target.checked)}
            />
            <span>
              <strong>Incluir gasto médio do cartão</strong>
              <span className="muted">
                {projection.data.cardAverageMonthly > 0
                  ? ` Estima ${money(projection.data.cardAverageMonthly, hidden)}/mês de compras à vista (média dos últimos 3 meses) nos meses futuros sem fatura fechada.`
                  : ' Estima compras à vista dos últimos 3 meses em meses futuros sem fatura fechada (ainda sem histórico suficiente).'}
              </span>
            </span>
          </label>
          {projection.data.hasPropertyWorstCase && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={propertyWorstCase}
                onChange={(e) => setPropertyWorstCase(e.target.checked)}
              />
              <span>
                <strong>Pior caso do imóvel (prazo do contrato)</strong>
                <span className="muted">
                  {' '}
                  Estende os juros de obra até a data limite do contrato e adia o início do
                  financiamento.
                </span>
              </span>
            </label>
          )}
        </section>
      )}

      {projection.isPending && <div className="skeleton" style={{ height: 320 }} />}
      {projection.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(projection.error)}
        </p>
      )}

      {lowest && (
        <section className="stat-row" aria-label="Resumo">
          <div className="card card--pad stat">
            <span className="muted">Menor saldo previsto</span>
            <strong className={`num ${lowest.negative ? 'expense' : ''}`}>
              {money(lowest.closingBalance, hidden)}
            </strong>
            <span className="muted">no fim de {monthLabel(lowest.month)}</span>
          </div>
          <div className="card card--pad stat">
            <span className="muted">Saldo no fim de {monthLabel(data.at(-1)?.month ?? '')}</span>
            <strong className="num">{money(data.at(-1)?.closingBalance ?? 0, hidden)}</strong>
            <span className="muted">
              hoje: {money(projection.data?.startingBalance ?? 0, hidden)}
            </span>
          </div>
        </section>
      )}

      {projection.data && (
        <section className="card card--pad stack" aria-label="Análise da projeção">
          <div className="section-head">
            <h2>Visão geral dos próximos 6 meses</h2>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={reviewBusy}
              onClick={() => void loadReview()}
            >
              <Sparkles size={15} aria-hidden="true" />
              {reviewBusy ? 'Analisando…' : 'Analisar projeção'}
            </button>
          </div>
          {reviewBusy && <AiLoadingBanner compact label="Analisando projeção…" />}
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

      {firstOverdue > 0 && (
        <Link to="/lancamentos?atrasados=1" className="alert alert--link">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>
            Inclui <strong className="num">{money(firstOverdue, hidden)}</strong> vencidos e não
            confirmados em {monthLabel(data[0]?.month ?? '')}. Resolver →
          </span>
        </Link>
      )}

      {negatives.length > 0 && (
        <p className="alert alert--icon" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <span>
            Saldo negativo previsto em{' '}
            {negatives.length === 1 ? '1 mês' : `${negatives.length} meses`}:{' '}
            {negatives.map((m) => monthLabel(m.month)).join(', ')}.
          </span>
        </p>
      )}

      {data.length > 0 && (
        <>
          <section className="card card--pad stack" aria-labelledby="chart-balance">
            <h2 id="chart-balance">Saldo no fim de cada mês</h2>
            <BarChart
              rows={data}
              rowKey={(m) => m.month}
              rowLabel={(m) => shortMonth(m.month)}
              series={[
                {
                  key: 'closing',
                  label: 'Saldo no fim do mês',
                  value: (m) => m.closingBalance,
                  color: (m) => (m.negative ? 'var(--expense)' : 'var(--series-1)'),
                },
              ]}
              formatValue={fmt}
              describe={(m) => (
                <>
                  <strong>{monthLabel(m.month)}</strong>
                  <span>
                    Saldo no fim: {money(m.closingBalance, hidden)}
                    {m.negative ? ' (negativo)' : ''}
                  </span>
                </>
              )}
              selected={sel?.month ?? null}
              onSelect={setSelected}
              summary={`Saldo previsto no fim de cada mês, de ${monthLabel(data[0]?.month ?? '')} a ${monthLabel(data.at(-1)?.month ?? '')}. Menor: ${money(lowest?.closingBalance ?? 0, hidden)} em ${monthLabel(lowest?.month ?? '')}.`}
            />
          </section>

          <section className="card card--pad stack" aria-labelledby="chart-flow">
            <h2 id="chart-flow">Entradas e saídas previstas</h2>
            <BarChart
              rows={data}
              rowKey={(m) => m.month}
              rowLabel={(m) => shortMonth(m.month)}
              series={[
                { key: 'in', label: 'Entradas', value: (m) => m.income, color: 'var(--series-1)' },
                { key: 'out', label: 'Saídas', value: outflow, color: 'var(--series-2)' },
              ]}
              formatValue={fmt}
              describe={(m) => (
                <>
                  <strong>{monthLabel(m.month)}</strong>
                  <span>Entradas: {money(m.income, hidden)}</span>
                  <span>Saídas: {money(outflow(m), hidden)}</span>
                </>
              )}
              selected={sel?.month ?? null}
              onSelect={setSelected}
              height={170}
              summary="Entradas e saídas previstas em cada mês."
            />
          </section>

          {sel && <MonthDetail m={sel} opts={opts} />}

          <details className="card card--pad">
            <summary>Como calculamos</summary>
            <div className="stack legal__body" style={{ marginTop: 8 }}>
              <p>
                <strong>Saldo inicial:</strong> soma do saldo atual das contas marcadas para somar
                nos totais.
              </p>
              <p>
                <strong>Entradas e saídas:</strong> receitas previstas, contas fixas, parcelas de
                carnês e dívidas, transferências previstas para/de contas fora dos totais e o que
                falta pagar de cada fatura no vencimento.
              </p>
              <p>
                <strong>Vencidos:</strong> despesas vencidas ainda não confirmadas entram no 1º mês
                (ainda vão sair); receitas vencidas e não confirmadas ficam de fora para não contar
                com dinheiro que ainda não caiu.
              </p>
              <p>
                <strong>Gasto médio do cartão:</strong> quando ligado, projeta a média dos últimos 3
                meses de compras à vista por cartão nos meses futuros sem fatura fechada (parcelas e
                fixas já entram pelo valor exato).
              </p>
              <p>
                <strong>Por que o saldo pode só aumentar:</strong> quando as receitas previstas
                superam os compromissos cadastrados (fixas, faturas, parcelas e dívidas), o saldo
                acumula mês a mês — gastos avulsos variáveis feitos direto na conta (Pix/débito do
                dia a dia) não são estimados automaticamente.
              </p>
            </div>
          </details>

          <details className="card card--pad table-view">
            <summary>Ver como tabela</summary>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Mês</th>
                    <th scope="col">Entradas</th>
                    <th scope="col">Saídas</th>
                    <th scope="col">Saldo no fim</th>
                  </tr>
                </thead>
                <tbody>
                  {data.map((m) => (
                    <tr key={m.month}>
                      <th scope="row">{monthLabel(m.month)}</th>
                      <td className="num">{money(m.income, hidden)}</td>
                      <td className="num">{money(outflow(m), hidden)}</td>
                      <td className={`num ${m.negative ? 'expense' : ''}`}>
                        {money(m.closingBalance, hidden)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </>
  );
}
