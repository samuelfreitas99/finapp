import type { Recurrence } from '@finapp/shared';
import { ChevronRight, Plus, Repeat, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { api, spacePath } from '../../lib/api';
import { categoryIcon } from '../../lib/category-icons';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useAccounts, useCategories, useRecurrences, useSpaceId } from '../../lib/queries';
import { recurrenceText } from '../../lib/recurrence-text';
import { errorText } from '../transactions/EntryForm';

function Group({ title, items }: { title: string; items: Recurrence[] }) {
  const { hidden } = useHiddenValues();
  const categories = useCategories();
  const accounts = useAccounts();
  const catById = new Map((categories.data ?? []).map((c) => [c.id, c]));
  const accById = new Map((accounts.data ?? []).map((a) => [a.id, a.name]));
  if (!items.length) return null;
  const monthly = items
    .filter((r) => r.frequency === 'monthly' && !r.endDate)
    .reduce((s, r) => s + r.amount, 0);
  return (
    <section className="stack" aria-label={title}>
      <div className="section-head">
        <h2>{title}</h2>
        {monthly > 0 && <span className="muted num">{money(monthly, hidden)} por mês</span>}
      </div>
      <ul className="list card">
        {items.map((r) => {
          const cat = r.categoryId ? catById.get(r.categoryId) : undefined;
          const Icon = r.type === 'transfer' ? Repeat : categoryIcon(cat?.icon);
          const next = r.next[0];
          const route =
            r.type === 'transfer' && r.accountId && r.toAccountId
              ? `${accById.get(r.accountId) ?? 'Conta'} → ${accById.get(r.toAccountId) ?? 'Conta'} · `
              : '';
          return (
            <li key={r.id}>
              <Link to={`/fixas/${r.id}`} className="row-link">
                <span
                  className="avatar"
                  style={{ background: cat?.color ?? 'var(--muted)' }}
                  aria-hidden="true"
                >
                  <Icon size={18} />
                </span>
                <span className="row-link__main">
                  <span className="row-link__title">{r.description}</span>
                  <span className="row-link__meta">
                    {route}
                    {recurrenceText(r)}
                    {r.variableAmount ? ', valor variável' : ''}
                    {next ? `. Próxima: ${formatDate(next.date)}` : ''}
                    {r.endDate ? `. Até ${formatDate(r.endDate)}` : ''}
                  </span>
                </span>
                <strong className={`num ${r.type === 'income' ? 'income' : ''}`}>
                  {money(r.amount, hidden)}
                </strong>
                <ChevronRight size={18} aria-hidden="true" className="muted" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

interface RecurrenceAiReview {
  source: 'ai' | 'deterministic';
  summary: string;
  monthlyFixedIncome: number;
  monthlyFixedExpense: number;
  commitmentPct: number | null;
  unregisteredPatterns: {
    description: string;
    avgAmount: number;
    kind: 'income' | 'expense';
    typicalDay: number;
    occurrences: number;
  }[];
  driftItems: {
    id: string;
    description: string;
    configuredAmount: number;
    recentAvgAmount: number;
    diffPct: number;
  }[];
}

/** Receitas e despesas fixas (recorrências). @see RN 3 */
export function RecurrencesPage() {
  const spaceId = useSpaceId();
  const toast = useToast();
  const { hidden } = useHiddenValues();
  const list = useRecurrences();
  const items = list.data ?? [];
  const [review, setReview] = useState<RecurrenceAiReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  const runReview = async () => {
    setReviewLoading(true);
    try {
      const res = await api<RecurrenceAiReview>(spacePath(spaceId, '/recurrences/ai-review'));
      setReview(res);
    } catch {
      toast({ text: 'Não foi possível revisar as fixas agora.' });
    } finally {
      setReviewLoading(false);
    }
  };

  return (
    <>
      <PageHeader
        title="Fixas"
        back="/mais"
        action={
          <Link to="/fixas/nova" className="btn btn--primary">
            <Plus size={18} aria-hidden="true" />
            Nova
          </Link>
        }
      />
      <p className="muted">
        Salário, aluguel, assinaturas, contas do mês. Cada uma gera os lançamentos previstos dos
        próximos 12 meses.
      </p>
      {list.isSuccess && (
        <section className="card card--pad stack" aria-label="Revisão inteligente">
          <div className="section-head">
            <h2>Revisão das fixas</h2>
            <button
              type="button"
              className="btn btn--ghost"
              disabled={reviewLoading}
              onClick={() => void runReview()}
            >
              <Sparkles size={16} aria-hidden="true" />
              {reviewLoading ? 'Revisando…' : 'Revisar fixas com assistente'}
            </button>
          </div>
          {reviewLoading && (
            <AiLoadingBanner
              compact
              label="Analisando seu histórico recente…"
              hint="Procurando cobranças recorrentes esquecidas e mudanças de valor."
            />
          )}
          {review && !reviewLoading && (
            <div className="stack">
              <p>{review.summary}</p>
              {review.driftItems.length > 0 && (
                <div className="stack">
                  <h3>Valores que mudaram</h3>
                  <ul className="list">
                    {review.driftItems.map((item) => (
                      <li key={item.id} className="pattern-row">
                        <div className="pattern-row__main">
                          <strong>{item.description}</strong>
                          <span className="muted">
                            Base {money(item.configuredAmount, hidden)} → média recente{' '}
                            {money(item.recentAvgAmount, hidden)} (
                            {item.diffPct > 0 ? `+${item.diffPct}` : item.diffPct}%)
                          </span>
                        </div>
                        <Link to={`/fixas/${item.id}`} className="btn btn--ghost">
                          Atualizar
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {review.unregisteredPatterns.length > 0 && (
                <div className="stack">
                  <h3>Possíveis fixas não cadastradas</h3>
                  <ul className="list">
                    {review.unregisteredPatterns.map((p) => {
                      const qs = new URLSearchParams({
                        descricao: p.description,
                        valor: String(p.avgAmount),
                        dia: String(p.typicalDay),
                        tipo: p.kind === 'income' ? 'receita' : 'despesa',
                      }).toString();
                      return (
                        <li key={`${p.kind}-${p.description}`} className="pattern-row">
                          <div className="pattern-row__main">
                            <strong>{p.description}</strong>
                            <span className="muted">
                              ~{money(p.avgAmount, hidden)}/mês · dia {p.typicalDay} (
                              {p.occurrences}x)
                            </span>
                          </div>
                          <Link to={`/fixas/nova?${qs}`} className="btn btn--ghost">
                            Cadastrar
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}
      {list.isPending && <div className="skeleton" style={{ height: 240 }} />}
      {list.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(list.error)}
        </p>
      )}
      {list.isSuccess && items.length === 0 && (
        <section className="card empty">
          <Repeat size={40} strokeWidth={1.5} aria-hidden="true" />
          <h2>Cadastre o que se repete</h2>
          <p className="muted">
            Comece pelo salário (dá para dividir em adiantamento e restante) e pelas contas fixas.
          </p>
          <Link to="/fixas/nova" className="btn btn--primary">
            <Plus size={18} aria-hidden="true" />
            Nova recorrência
          </Link>
        </section>
      )}
      <Group title="Receitas" items={items.filter((r) => r.type === 'income')} />
      <Group title="Despesas" items={items.filter((r) => r.type === 'expense')} />
      <Group title="Transferências" items={items.filter((r) => r.type === 'transfer')} />
    </>
  );
}
