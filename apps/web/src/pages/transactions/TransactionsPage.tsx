import { addYearMonths } from '@finapp/core';
import type { Transaction } from '@finapp/shared';
import {
  ArrowLeftRight,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  ListOrdered,
  Plus,
  Scale,
  Search,
  Trash2,
} from 'lucide-react';
import { useDeferredValue, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu, type SelectMenuOption } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { categoryIcon } from '../../lib/category-icons';
import { currentMonth, dayLabel, monthLabel, monthRange, today } from '../../lib/dates';
import { money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import { transactionHref } from '../../lib/links';
import {
  useAccounts,
  useBatchTransactions,
  useCards,
  useCategories,
  useTransactions,
  type TransactionFilters,
} from '../../lib/queries';
import { ConfirmPlanned } from './ConfirmPlanned';
import { errorText } from './EntryForm';

type Filter = 'all' | 'overdue' | 'expense' | 'income' | 'transfer' | 'planned' | 'receivable';

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'Todos' },
  { value: 'overdue', label: 'Atrasados' },
  { value: 'expense', label: 'Despesas' },
  { value: 'income', label: 'Receitas' },
  { value: 'transfer', label: 'Transferências' },
  { value: 'planned', label: 'Previstos' },
  { value: 'receivable', label: 'A receber' },
];

/** Efeito no saldo (positivo entra, negativo sai). */
function signed(t: Transaction): number {
  if (t.type === 'income' || t.type === 'transfer_in') return t.amount;
  if (t.type === 'adjustment') return t.amount;
  return -t.amount;
}

function toneOf(t: Transaction) {
  if (t.type === 'transfer_in' || t.type === 'transfer_out') return 'transfer';
  return signed(t) >= 0 ? 'income' : 'expense';
}

export function TransactionsPage() {
  const toast = useToast();
  const [params] = useSearchParams();
  const paramMonth = params.get('mes');
  const paramTipo = params.get('tipo');
  const paramOverdue = params.get('atrasados') === '1';
  const initialFilter: Filter = paramOverdue
    ? 'overdue'
    : paramTipo === 'expense' ||
        paramTipo === 'income' ||
        paramTipo === 'transfer' ||
        paramTipo === 'planned' ||
        paramTipo === 'receivable'
      ? paramTipo
      : 'all';
  const [month, setMonth] = useState(
    paramMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(paramMonth) ? paramMonth : currentMonth,
  );
  const [filter, setFilter] = useState<Filter>(initialFilter);
  // Conta ou cartão (`card:<id>`) e categoria.
  const [source, setSource] = useState(params.get('conta') ?? '');
  const [categoryId, setCategoryId] = useState(params.get('categoria') ?? '');
  const [search, setSearch] = useState('');
  const q = useDeferredValue(search.trim());
  const { hidden } = useHiddenValues();

  // Modo de seleção múltipla (14.4).
  const [selecting, setSelecting] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [bulkCategory, setBulkCategory] = useState<string>('');
  const batch = useBatchTransactions();

  const filters: TransactionFilters = {
    ...(filter === 'overdue' ? { overdue: 'true' } : monthRange(month)),
    ...(source.startsWith('card:')
      ? { cardId: source.slice('card:'.length) }
      : { accountId: source }),
    categoryId,
    q: q.length >= 2 ? q : '',
    status: filter === 'planned' || filter === 'receivable' ? 'planned' : '',
    type:
      filter === 'expense' || filter === 'income'
        ? filter
        : filter === 'receivable'
          ? 'income'
          : '',
  };
  const list = useTransactions(filters);
  const accounts = useAccounts({ includeArchived: true });
  const categories = useCategories();

  const cards = useCards({ includeArchived: true });
  const accountName = useMemo(
    () =>
      new Map([
        ...(accounts.data ?? []).map((a) => [a.id, a.name] as const),
        ...(cards.data ?? []).map((c) => [c.id, `Cartão ${c.name}`] as const),
      ]),
    [accounts.data, cards.data],
  );
  const categoryById = useMemo(
    () => new Map((categories.data ?? []).map((c) => [c.id, c])),
    [categories.data],
  );

  const items = useMemo(
    () =>
      (list.data?.pages.flatMap((p) => p.items) ?? []).filter(
        (t) => filter !== 'transfer' || t.transferId,
      ),
    [list.data, filter],
  );
  const days = new Map<string, Transaction[]>();
  for (const t of items) days.set(t.date, [...(days.get(t.date) ?? []), t]);
  const ref = today();

  const income = items.filter((t) => t.type === 'income').reduce((s, t) => s + t.amount, 0);
  const expense = items.filter((t) => t.type === 'expense').reduce((s, t) => s + t.amount, 0);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedItems = useMemo(
    () => items.filter((t) => selectedSet.has(t.id)),
    [items, selectedSet],
  );
  const hasPlannedSelected = selectedItems.some((t) => t.status === 'planned' && !t.invoiceId);
  const hasIncomeSelected = selectedItems.some(
    (t) => t.type === 'income' && !t.transferId && !t.invoicePaymentId,
  );
  const bulkCategoryOptions = useMemo<SelectMenuOption[]>(() => {
    const all = (categories.data ?? []).filter((c) => !c.isSystem && !c.archived);
    const opts: SelectMenuOption[] = [
      { value: '', label: 'Trocar categoria para…' },
      { value: '__none__', label: 'Sem categoria' },
    ];
    for (const kind of ['expense', 'income'] as const) {
      const group = kind === 'expense' ? 'Despesas' : 'Receitas';
      const byKind = all.filter((c) => c.kind === kind);
      const parents = byKind
        .filter((c) => !c.parentId)
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
      const parentIds = new Set(parents.map((p) => p.id));
      for (const p of parents) {
        opts.push({ value: p.id, label: p.name, group });
        const children = byKind
          .filter((c) => c.parentId === p.id)
          .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
        for (const ch of children) {
          opts.push({ value: ch.id, label: ch.name, group, indent: true, subtitle: p.name });
        }
      }
      for (const o of byKind.filter((c) => c.parentId && !parentIds.has(c.parentId))) {
        opts.push({ value: o.id, label: o.name, group });
      }
    }
    return opts;
  }, [categories.data]);

  const toggleId = (id: string) =>
    setSelectedIds((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const clearSelection = () => {
    setSelectedIds([]);
    setSelecting(false);
    setBulkCategory('');
  };

  const runBatch = (
    body:
      | { action: 'settle'; ids: string[] }
      | { action: 'delete'; ids: string[] }
      | { action: 'mark_third_party'; ids: string[] }
      | { action: 'mark_reimbursement'; ids: string[] }
      | { action: 'categorize'; ids: string[]; categoryId: string | null },
    msg: (n: number) => string,
  ) => {
    batch.mutate(body, {
      onSuccess: (r) => {
        toast({ text: msg(r.affected) });
        clearSelection();
      },
    });
  };

  return (
    <>
      <PageHeader
        title="Lançamentos"
        action={
          <div style={{ display: 'flex', gap: 8 }}>
            <button
              type="button"
              className="btn"
              aria-pressed={selecting}
              onClick={() => {
                if (selecting) clearSelection();
                else setSelecting(true);
              }}
            >
              <CheckSquare size={18} aria-hidden="true" />
              {selecting ? 'Cancelar' : 'Selecionar'}
            </button>
            <Link to="/lancar" className="btn btn--primary">
              <Plus size={18} aria-hidden="true" />
              Lançar
            </Link>
          </div>
        }
      />

      {filter !== 'overdue' && (
        <div className="month-nav" role="group" aria-label="Mês">
          <button
            type="button"
            className="icon-btn"
            aria-label="Mês anterior"
            onClick={() => setMonth((m) => addYearMonths(m, -1))}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </button>
          <span className="month-nav__label" aria-live="polite">
            {monthLabel(month)}
          </span>
          <button
            type="button"
            className="icon-btn"
            aria-label="Próximo mês"
            onClick={() => setMonth((m) => addYearMonths(m, 1))}
          >
            <ChevronRight size={20} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="search">
        <Search size={18} aria-hidden="true" />
        <input
          className="input"
          type="search"
          placeholder="Buscar descrição, observação ou Pix"
          aria-label="Buscar lançamentos"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="chips" role="group" aria-label="Filtrar">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            className="chip"
            aria-pressed={filter === f.value}
            onClick={() => {
              setFilter(f.value);
              setSelectedIds([]);
            }}
          >
            {f.label}
          </button>
        ))}
        <select
          className="chip chip--select"
          aria-label="Conta ou cartão"
          value={source}
          onChange={(e) => setSource(e.target.value)}
        >
          <option value="">Todas as contas</option>
          <optgroup label="Contas">
            {(accounts.data ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </optgroup>
          {(cards.data ?? []).length > 0 && (
            <optgroup label="Cartões">
              {(cards.data ?? []).map((c) => (
                <option key={c.id} value={`card:${c.id}`}>
                  {c.name}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <select
          className="chip chip--select"
          aria-label="Categoria"
          value={categoryId}
          onChange={(e) => setCategoryId(e.target.value)}
        >
          <option value="">Todas as categorias</option>
          {(categories.data ?? [])
            .filter((c) => !c.isSystem && !c.parentId)
            .flatMap((c) => [
              <option key={c.id} value={c.id}>
                {c.name}
              </option>,
              ...(categories.data ?? [])
                .filter((sub) => sub.parentId === c.id)
                .map((sub) => (
                  <option key={sub.id} value={sub.id}>
                    {'  '}↳ {sub.name}
                  </option>
                )),
            ])}
        </select>
      </div>

      {selecting && (
        <section className="card card--pad stack" aria-label="Ações em lote">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <strong>
              {selectedIds.length} {selectedIds.length === 1 ? 'selecionado' : 'selecionados'}
            </strong>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => setSelectedIds(items.map((t) => t.id))}
              >
                Selecionar todos ({items.length})
              </button>
              {selectedIds.length > 0 && (
                <button type="button" className="btn btn--ghost" onClick={() => setSelectedIds([])}>
                  Limpar
                </button>
              )}
            </div>
          </div>
          {batch.isError && (
            <p className="alert alert--error" role="alert">
              {errorText(batch.error)}
            </p>
          )}
          {selectedIds.length > 0 && (
            <div className="stack">
              <div className="form-actions">
                {hasPlannedSelected && (
                  <button
                    type="button"
                    className="btn btn--primary"
                    disabled={batch.isPending}
                    onClick={() =>
                      runBatch(
                        { action: 'settle', ids: selectedIds },
                        (n) => `${n} lançamentos confirmados.`,
                      )
                    }
                  >
                    Confirmar previstos
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={batch.isPending}
                  onClick={() =>
                    runBatch(
                      { action: 'mark_third_party', ids: selectedIds },
                      (n) => `${n} lançamentos marcados como Terceiros (fora dos relatórios).`,
                    )
                  }
                >
                  Marcar como Terceiros
                </button>
                {hasIncomeSelected && (
                  <button
                    type="button"
                    className="btn"
                    disabled={batch.isPending}
                    onClick={() =>
                      runBatch(
                        { action: 'mark_reimbursement', ids: selectedIds },
                        (n) => `${n} entradas marcadas como Reembolso.`,
                      )
                    }
                  >
                    Marcar como Reembolso
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn--danger"
                  disabled={batch.isPending}
                  onClick={() => {
                    if (!window.confirm(`Excluir ${selectedIds.length} lançamentos selecionados?`))
                      return;
                    runBatch(
                      { action: 'delete', ids: selectedIds },
                      (n) => `${n} lançamentos excluídos.`,
                    );
                  }}
                >
                  <Trash2 size={16} aria-hidden="true" />
                  Excluir
                </button>
              </div>
              <div className="field-row">
                <SelectMenu
                  compact
                  searchable
                  ariaLabel="Nova categoria em lote"
                  title="Trocar categoria em lote"
                  value={bulkCategory}
                  onChange={setBulkCategory}
                  options={bulkCategoryOptions}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={batch.isPending || !bulkCategory}
                  onClick={() =>
                    runBatch(
                      {
                        action: 'categorize',
                        ids: selectedIds,
                        categoryId: bulkCategory === '__none__' ? null : bulkCategory,
                      },
                      (n) => `Categoria atualizada em ${n} lançamentos.`,
                    )
                  }
                >
                  Aplicar categoria
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {list.isSuccess && items.length > 0 && filter === 'all' && (
        <div className="month-summary">
          <div className="card card--pad">
            <span className="muted">Entradas</span>
            <strong className="num income">{money(income, hidden, true)}</strong>
          </div>
          <div className="card card--pad">
            <span className="muted">Saídas</span>
            <strong className="num expense">{money(-expense, hidden, true)}</strong>
          </div>
        </div>
      )}

      {list.isPending && <div className="skeleton" style={{ height: 320 }} />}
      {list.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(list.error)}{' '}
          <button type="button" className="btn btn--ghost" onClick={() => void list.refetch()}>
            Tentar de novo
          </button>
        </p>
      )}

      {list.isSuccess && items.length === 0 && (
        <section className="card empty">
          <ListOrdered size={40} strokeWidth={1.5} aria-hidden="true" />
          <h2>{filter === 'overdue' ? 'Nenhum atrasado' : `Nada em ${monthLabel(month)}`}</h2>
          <p className="muted">
            {filter === 'overdue'
              ? 'Todos os lançamentos previstos vencidos já foram resolvidos.'
              : q || filter !== 'all' || source || categoryId
                ? 'Nenhum lançamento com esses filtros.'
                : 'Use o + para lançar uma despesa, receita ou transferência.'}
          </p>
        </section>
      )}

      {[...days].map(([date, dayItems]) => {
        const net = dayItems.reduce((s, t) => s + signed(t), 0);
        return (
          <section key={date} className="day" aria-label={dayLabel(date, ref)}>
            <header className="day__head">
              <h2>{dayLabel(date, ref)}</h2>
              <span className="num muted">{money(net, hidden, true)}</span>
            </header>
            <ul className="list card">
              {dayItems.map((t) => {
                const cat = t.categoryId ? categoryById.get(t.categoryId) : undefined;
                const isTransfer = Boolean(t.transferId);
                const Icon = isTransfer
                  ? ArrowLeftRight
                  : t.type === 'adjustment'
                    ? Scale
                    : categoryIcon(cat?.icon);
                const planned = t.status === 'planned';
                // Compra/parcela no cartão não se confirma: ela já está na fatura.
                const onCardBill = planned && Boolean(t.cardId) && !t.estimated;
                const meta = [
                  isTransfer
                    ? `${t.type === 'transfer_out' ? 'Saiu de' : 'Entrou em'} ${accountName.get(t.accountId ?? '') ?? 'conta'}`
                    : [cat?.name, accountName.get(t.accountId ?? t.cardId ?? '')]
                        .filter(Boolean)
                        .join(', '),
                  t.paymentMethod === 'pix' ? 'Pix' : '',
                ]
                  .filter(Boolean)
                  .join(', ');
                const checked = selectedSet.has(t.id);
                const rowBody = (
                  <>
                    <span
                      className="avatar"
                      style={{
                        background: isTransfer ? 'var(--transfer)' : (cat?.color ?? 'var(--muted)'),
                      }}
                      aria-hidden="true"
                    >
                      <Icon size={18} />
                    </span>
                    <span className="row-link__main">
                      <span className="row-link__title">{t.description}</span>
                      <span className="row-link__meta">
                        {planned && (
                          <span className="pill">
                            {t.estimated ? 'Estimado' : onCardBill ? 'Na fatura' : 'Previsto'}
                          </span>
                        )}
                        {meta}
                      </span>
                    </span>
                    <strong className={`num ${toneOf(t)}`}>{money(signed(t), hidden, true)}</strong>
                  </>
                );
                return (
                  <li key={t.id} className={planned ? 'tx tx--planned' : 'tx'}>
                    {selecting ? (
                      <label className="row-link" style={{ cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          aria-label={`Selecionar ${t.description}`}
                          onChange={() => toggleId(t.id)}
                        />
                        {rowBody}
                      </label>
                    ) : (
                      <Link to={transactionHref(t)} className="row-link">
                        {rowBody}
                      </Link>
                    )}
                    {!selecting && planned && !onCardBill && <ConfirmPlanned t={t} />}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}

      {list.hasNextPage && (
        <button
          type="button"
          className="btn btn--block"
          disabled={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage()}
        >
          {list.isFetchingNextPage ? 'Carregando…' : 'Carregar mais'}
        </button>
      )}
    </>
  );
}
