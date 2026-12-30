import type { InsightsResponse, SimulateScenarioResponse } from '@finapp/shared';
import { useQuery, useMutation } from '@tanstack/react-query';
import { Sparkles, TrendingUp, AlertTriangle, Calculator } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { IntegerInput } from '../../components/NumberInputs';
import { PageHeader } from '../../components/PageHeader';
import { api, spacePath } from '../../lib/api';
import { monthLabel } from '../../lib/dates';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useSpaceId } from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

const FREQ_LABEL = {
  monthly: 'mensal',
  weekly: 'semanal',
  yearly: 'anual',
} as const;

export function InsightsPage() {
  const spaceId = useSpaceId();
  const navigate = useNavigate();
  const { hidden } = useHiddenValues();
  const [withAi, setWithAi] = useState(false);

  const insights = useQuery({
    queryKey: ['insights', spaceId, withAi],
    queryFn: () =>
      api<InsightsResponse>(spacePath(spaceId, `/insights${withAi ? '?narrative=true' : ''}`)),
    enabled: Boolean(spaceId),
  });

  const [simLabel, setSimLabel] = useState('Nova despesa');
  const [simMonthlyExp, setSimMonthlyExp] = useState(0);
  const [simMonthlyInc, setSimMonthlyInc] = useState(0);
  const [simOneTime, setSimOneTime] = useState(0);
  const [simMonths, setSimMonths] = useState(6);

  const simulate = useMutation({
    mutationFn: () =>
      api<SimulateScenarioResponse>(spacePath(spaceId, '/insights/simulate'), {
        method: 'POST',
        body: {
          label: simLabel.trim() || 'Simulação',
          months: simMonths,
          monthlyExpenseDelta: simMonthlyExp,
          monthlyIncomeDelta: simMonthlyInc,
          oneTimeExpense: simOneTime,
        },
      }),
  });

  const data = insights.data;

  return (
    <div className="stack">
      <PageHeader title="Análises e previsões" back="/mais" />
      <p className="muted">
        Padrões detectados automaticamente nos últimos 6 meses (sem criar lançamentos).
      </p>

      {insights.isPending && <div className="skeleton" style={{ height: 260 }} />}
      {insights.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(insights.error)}
        </p>
      )}

      {data && (
        <>
          <section className="card card--pad stack">
            <div className="section-head">
              <h2>Resumo do mês ({monthLabel(data.month)})</h2>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setWithAi(true)}
                disabled={withAi && insights.isFetching}
              >
                <Sparkles size={16} aria-hidden="true" /> Gerar explicação inteligente
              </button>
            </div>
            <div className="stat-row">
              <div className="stat">
                <span className="muted">Receitas realizadas</span>
                <strong className="num income">{money(data.currentIncome, hidden)}</strong>
              </div>
              <div className="stat">
                <span className="muted">Despesas realizadas</span>
                <strong className="num expense">{money(data.currentExpense, hidden)}</strong>
              </div>
              <div className="stat">
                <span className="muted">Comprometimento da renda</span>
                <strong className="num">
                  {data.behavior.incomeCommitmentPct !== null
                    ? `${data.behavior.incomeCommitmentPct}%`
                    : '—'}
                </strong>
              </div>
              <div className="stat">
                <span className="muted">Recorrências/mês (estimado)</span>
                <strong className="num">{money(data.behavior.subscriptionsTotal, hidden)}</strong>
              </div>
            </div>
            {withAi && insights.isFetching && (
              <AiLoadingBanner compact label="Gerando resumo inteligente…" />
            )}
            {data.narrative && !insights.isFetching && (
              <p className="alert" role="status">
                <strong>Resumo inteligente (estimativa):</strong> {data.narrative}
              </p>
            )}
          </section>

          <section className="card card--pad stack">
            <div className="section-head">
              <h2 style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <AlertTriangle size={18} aria-hidden="true" /> Comportamento e alertas
              </h2>
            </div>
            {data.behavior.categorySpikes.length === 0 &&
            data.behavior.recurringIncreases.length === 0 &&
            data.behavior.outliers.length === 0 ? (
              <p className="muted">Nenhum aumento fora do padrão identificado neste mês.</p>
            ) : (
              <div className="stack">
                {data.behavior.categorySpikes.map((s) => (
                  <p key={s.categoryId} className="alert">
                    <strong>{s.categoryName}:</strong> +{s.increasePct}% vs média dos últimos meses
                    ({money(s.currentAmount, hidden)} agora vs média{' '}
                    {money(s.averagePrevious, hidden)}).
                  </p>
                ))}
                {data.behavior.recurringIncreases.map((r) => (
                  <p key={r.description} className="alert">
                    <strong>Reajuste em {r.description}:</strong> +{r.increasePct}% (de{' '}
                    {money(r.previousAverage, hidden)} para {money(r.lastAmount, hidden)}).
                  </p>
                ))}
                {data.behavior.outliers.map((o) => (
                  <p key={o.id} className="alert">
                    <strong>Gasto fora do padrão ({formatDate(o.date)}):</strong> {o.description} (
                    {money(o.amount, hidden)}) — média em {o.categoryName}:{' '}
                    {money(o.categoryAverage, hidden)}.
                  </p>
                ))}
              </div>
            )}
          </section>

          <section className="card card--pad stack">
            <div className="section-head">
              <h2 style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <TrendingUp size={18} aria-hidden="true" /> Padrões recorrentes detectados
              </h2>
            </div>
            <p className="muted">
              São padrões estimados a partir do histórico (aceita valores variáveis como salário,
              luz e água). Nada é lançado automaticamente.
            </p>
            {data.recurringPatterns.length === 0 ? (
              <p className="muted">
                Ainda não há histórico suficiente (mínimo 2 meses) para detectar padrões.
              </p>
            ) : (
              <ul className="list">
                {data.recurringPatterns.map((p) => {
                  const qs = new URLSearchParams({
                    tipo: p.type === 'income' ? 'receita' : 'despesa',
                    desc: p.description,
                    valor: String(p.averageAmount),
                    dia: String(p.approxDay),
                    variavel: p.isVariable ? '1' : '0',
                    ...(p.categoryId ? { cat: p.categoryId } : {}),
                  }).toString();
                  return (
                    <li key={p.key} className="pattern-row">
                      <div className="pattern-row__main">
                        <strong>{p.description}</strong>
                        <span className="muted">
                          {p.type === 'income' ? 'Receita' : 'Despesa'} {FREQ_LABEL[p.frequency]} ·
                          dia aprox. {p.approxDay} · {p.occurrences}x
                          {p.isVariable
                            ? ` · variável (${money(p.minAmount, hidden)} a ${money(p.maxAmount, hidden)})`
                            : ''}
                          {' · '}próxima estimativa: {formatDate(p.nextEstimatedDate)}
                        </span>
                      </div>
                      <div className="pattern-row__side">
                        <span className={`num ${p.type === 'income' ? 'income' : 'expense'}`}>
                          ~{money(p.averageAmount, hidden)}
                        </span>
                        {p.alreadyRegistered ? (
                          <span className="ai-badge">Já cadastrada</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => navigate(`/fixas/nova?${qs}`)}
                          >
                            Criar fixa
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="card card--pad stack">
            <div className="section-head">
              <h2 style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <Calculator size={18} aria-hidden="true" /> Simulador “E se…” (estimativa)
              </h2>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Cenário</span>
                <input
                  className="input"
                  value={simLabel}
                  onChange={(e) => setSimLabel(e.target.value)}
                />
              </label>
              <label className="field" htmlFor="sim-months">
                <span>Meses</span>
                <IntegerInput
                  id="sim-months"
                  className="input"
                  min={1}
                  max={120}
                  value={simMonths}
                  onChange={setSimMonths}
                />
              </label>
            </div>
            <div className="field-row">
              <label className="field" htmlFor="sim-monthly-exp">
                <span>Gasto mensal extra</span>
                <MoneyInput
                  id="sim-monthly-exp"
                  value={simMonthlyExp}
                  onChange={setSimMonthlyExp}
                />
              </label>
              <label className="field" htmlFor="sim-monthly-inc">
                <span>Receita mensal extra</span>
                <MoneyInput
                  id="sim-monthly-inc"
                  value={simMonthlyInc}
                  onChange={setSimMonthlyInc}
                />
              </label>
              <label className="field" htmlFor="sim-one-time">
                <span>Gasto pontual (mês atual)</span>
                <MoneyInput id="sim-one-time" value={simOneTime} onChange={setSimOneTime} />
              </label>
            </div>
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => simulate.mutate()}
              disabled={simulate.isPending}
            >
              {simulate.isPending ? 'Calculando…' : 'Simular impacto'}
            </button>
            {simulate.isError && (
              <p className="alert alert--error" role="alert">
                {errorText(simulate.error)}
              </p>
            )}
            {simulate.data && (
              <div className="stack">
                <p className="alert">
                  <strong>Estimativa para “{simulate.data.label}”:</strong> saldo final{' '}
                  <span className="num">{money(simulate.data.endBalance, hidden)}</span> (diferença
                  de <span className="num">{money(simulate.data.deltaEndBalance, hidden)}</span> vs
                  projeção atual) · menor saldo:{' '}
                  <span className="num">{money(simulate.data.lowestBalance, hidden)}</span> ·
                  poupança média/mês:{' '}
                  <span className="num">{money(simulate.data.monthlySavingsCapacity, hidden)}</span>
                  .
                </p>
                {simulate.data.negativeMonths.length > 0 && (
                  <p className="field-error" role="alert">
                    Meses com saldo negativo estimado:{' '}
                    {simulate.data.negativeMonths.map(monthLabel).join(', ')}.
                  </p>
                )}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
