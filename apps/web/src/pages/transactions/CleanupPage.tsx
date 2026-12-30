import { CheckCircle2, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { useCategories, useQuickPatchTransaction, useTransactionCleanup } from '../../lib/queries';
import { errorText } from './EntryForm';

type Tab = 'uncategorized' | 'reimbursements';

/** Assistente rápido de faxina: categorizar e vincular reembolsos em 1 clique (22.2 #2). */
export function CleanupPage() {
  const toast = useToast();
  const { hidden } = useHiddenValues();
  const cleanup = useTransactionCleanup();
  const categories = useCategories();
  const patch = useQuickPatchTransaction();
  const [tab, setTab] = useState<Tab>('uncategorized');
  const [chosenExpense, setChosenExpense] = useState<Record<string, string>>({});

  const groupedCats = useMemo(() => {
    const all = (categories.data ?? []).filter((c) => !c.isSystem && !c.archived);
    const build = (kind: 'income' | 'expense') => {
      const ofKind = all.filter((c) => c.kind === kind);
      const parents = ofKind
        .filter((c) => !c.parentId)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      const items: { value: string; label: string; indent: boolean; subtitle?: string }[] = [];
      for (const p of parents) {
        items.push({ value: p.id, label: p.name, indent: false });
        for (const ch of ofKind
          .filter((c) => c.parentId === p.id)
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'))) {
          items.push({ value: ch.id, label: ch.name, indent: true, subtitle: p.name });
        }
      }
      return items;
    };
    return { expense: build('expense'), income: build('income') };
  }, [categories.data]);

  const uncat = cleanup.data?.uncategorized ?? [];
  const reimb = cleanup.data?.unlinkedReimbursements ?? [];

  const applyCategory = (txId: string, categoryId: string, label?: string) => {
    if (!categoryId) return;
    patch.mutate(
      { id: txId, categoryId },
      {
        onSuccess: () =>
          toast({ text: label ? `Categoria “${label}” aplicada.` : 'Categoria atualizada.' }),
      },
    );
  };

  const linkReimbursement = (txId: string, targetId: string) => {
    if (!targetId) return;
    patch.mutate(
      { id: txId, reimbursesTransactionId: targetId },
      {
        onSuccess: () => toast({ text: 'Reembolso vinculado à despesa original.' }),
      },
    );
  };

  return (
    <>
      <PageHeader title="Faxina de categorias" back="/mais" />
      <p className="muted">
        Organize rapidamente lançamentos sem categoria e reembolsos sem vínculo para manter os
        relatórios fiéis.
      </p>

      {patch.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(patch.error)}
        </p>
      )}

      <div className="segmented" role="tablist" aria-label="Tipo de pendência">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'uncategorized'}
          aria-pressed={tab === 'uncategorized'}
          onClick={() => setTab('uncategorized')}
        >
          Sem categoria ({uncat.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'reimbursements'}
          aria-pressed={tab === 'reimbursements'}
          onClick={() => setTab('reimbursements')}
        >
          Reembolsos ({reimb.length})
        </button>
      </div>

      {cleanup.isPending && <div className="skeleton" style={{ height: 220 }} />}
      {cleanup.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(cleanup.error)}
        </p>
      )}

      {cleanup.isSuccess && tab === 'uncategorized' && (
        <>
          {uncat.length === 0 ? (
            <section className="card empty">
              <CheckCircle2 size={44} className="income" aria-hidden="true" />
              <h2>Tudo organizado!</h2>
              <p className="muted">Nenhum lançamento efetivado sem categoria.</p>
            </section>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {uncat.map((item) => (
                <li key={item.id} className="card card--pad stack">
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <Link to={`/lancamentos/${item.id}`} className="row-link__title">
                        {item.description}
                      </Link>
                      <p className="muted">
                        {formatDate(item.date)}
                        {item.cardName
                          ? ` · ${item.cardName}`
                          : item.accountName
                            ? ` · ${item.accountName}`
                            : ''}
                      </p>
                    </div>
                    <strong className={`num ${item.type === 'income' ? 'income' : 'expense'}`}>
                      {money(item.type === 'income' ? item.amount : -item.amount, hidden, true)}
                    </strong>
                  </div>
                  <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
                    {item.suggestedCategoryId && item.suggestedCategoryName && (
                      <button
                        type="button"
                        className="btn btn--primary"
                        disabled={patch.isPending}
                        onClick={() =>
                          applyCategory(
                            item.id,
                            item.suggestedCategoryId as string,
                            item.suggestedCategoryName ?? undefined,
                          )
                        }
                      >
                        <Sparkles size={15} aria-hidden="true" />
                        Aplicar: {item.suggestedCategoryName}
                      </button>
                    )}
                    <SelectMenu
                      compact
                      searchable
                      ariaLabel={`Escolher categoria para ${item.description}`}
                      placeholder="Escolher categoria…"
                      value=""
                      disabled={patch.isPending}
                      onChange={(val) => {
                        const found = groupedCats[item.type].find((o) => o.value === val);
                        applyCategory(item.id, val, found?.label);
                      }}
                      options={groupedCats[item.type]}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {cleanup.isSuccess && tab === 'reimbursements' && (
        <>
          {reimb.length === 0 ? (
            <section className="card empty">
              <CheckCircle2 size={44} className="income" aria-hidden="true" />
              <h2>Tudo vinculado!</h2>
              <p className="muted">Nenhum reembolso aguardando vínculo com despesa original.</p>
            </section>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {reimb.map((item) => {
                const defaultCand =
                  item.candidates.find((c) => c.exactAmount)?.id ?? item.candidates[0]?.id ?? '';
                const selected = chosenExpense[item.id] ?? defaultCand;
                return (
                  <li key={item.id} className="card card--pad stack">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        flexWrap: 'wrap',
                      }}
                    >
                      <div>
                        <Link to={`/lancamentos/${item.id}`} className="row-link__title">
                          {item.description}
                        </Link>
                        <p className="muted">
                          {formatDate(item.date)}
                          {item.accountName ? ` · ${item.accountName}` : ''}
                        </p>
                      </div>
                      <strong className="num income">{money(item.amount, hidden, true)}</strong>
                    </div>
                    {item.candidates.length === 0 ? (
                      <p className="muted">
                        Nenhuma despesa candidata próxima (±45 dias).{' '}
                        <Link to={`/lancamentos/${item.id}`}>Editar manualmente</Link>
                      </p>
                    ) : (
                      <div className="form-actions" style={{ justifyContent: 'flex-start' }}>
                        <SelectMenu
                          compact
                          searchable
                          ariaLabel={`Despesa original de ${item.description}`}
                          value={selected}
                          onChange={(val) =>
                            setChosenExpense((cur) => ({ ...cur, [item.id]: val }))
                          }
                          options={item.candidates.map((c) => ({
                            value: c.id,
                            label: c.description,
                            subtitle: `${formatDate(c.date)} · ${money(c.amount, hidden)}`,
                            ...(c.exactAmount ? { badge: 'Mesmo valor' } : {}),
                          }))}
                        />
                        <button
                          type="button"
                          className="btn btn--primary"
                          disabled={patch.isPending || !selected}
                          onClick={() => linkReimbursement(item.id, selected)}
                        >
                          Vincular
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </>
  );
}
