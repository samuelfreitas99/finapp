import { parseReminderNaturalText, todayIn } from '@finapp/core';
import type { Reminder, ReminderRepeat, ReminderSuggestion } from '@finapp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  ListChecks,
  Pencil,
  Plus,
  Repeat,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PageHeader } from '../components/PageHeader';
import { SelectMenu } from '../components/SelectMenu';
import { useToast } from '../components/Toast';
import { api } from '../lib/api';
import { errorText } from './transactions/EntryForm';

const KEY = ['reminders'];
const SUGGESTIONS_KEY = ['reminders', 'suggestions'];

const REPEAT_LABEL: Record<ReminderRepeat, string> = {
  none: 'Não repete',
  daily: 'Todo dia',
  weekly: 'Toda semana',
  monthly: 'Todo mês',
  yearly: 'Todo ano',
};

type FilterKey = 'pending' | 'overdue' | 'scheduled' | 'checklist';

function when(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso));
}

function spDateOf(iso: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(iso));
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

function toLocalInputValue(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(d);
  const g = (t: string) => parts.find((p) => p.type === t)?.value ?? '00';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}

/** Lembretes e checklist inteligente, com interpretação de texto e sugestões reais. */
export function RemindersPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const today = todayIn();

  const list = useQuery({
    queryKey: KEY,
    queryFn: () => api<{ items: Reminder[] }>('/api/reminders').then((r) => r.items),
  });
  const suggestionsQuery = useQuery({
    queryKey: SUGGESTIONS_KEY,
    queryFn: () =>
      api<{ items: ReminderSuggestion[] }>('/api/reminders/suggestions').then((r) => r.items),
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: KEY });
    qc.invalidateQueries({ queryKey: SUGGESTIONS_KEY });
  };

  const create = useMutation({
    mutationFn: (body: unknown) => api<Reminder>('/api/reminders', { method: 'POST', body }),
    onSuccess: invalidate,
  });
  const update = useMutation({
    mutationFn: ({
      id,
      ...body
    }: {
      id: string;
      title?: string;
      notes?: string | null;
      dueAt?: string | null;
      repeat?: ReminderRepeat;
      done?: boolean;
    }) => api<Reminder>(`/api/reminders/${id}`, { method: 'PATCH', body }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/api/reminders/${id}`, { method: 'DELETE' }),
    onSuccess: invalidate,
  });
  const clearDone = useMutation({
    mutationFn: () => api<{ deleted: number }>('/api/reminders/done', { method: 'DELETE' }),
    onSuccess: (res) => {
      invalidate();
      toast({ text: `${res.deleted} ${res.deleted === 1 ? 'item limpo' : 'itens limpos'}.` });
    },
  });

  const [rawInput, setRawInput] = useState('');
  const [notes, setNotes] = useState('');
  const [at, setAt] = useState('');
  const [repeat, setRepeat] = useState<ReminderRepeat>('none');
  const [showOptions, setShowOptions] = useState(false);
  const [filter, setFilter] = useState<FilterKey>('pending');
  const [showDone, setShowDone] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editAt, setEditAt] = useState('');
  const [editRepeat, setEditRepeat] = useState<ReminderRepeat>('none');

  const parsed = useMemo(() => parseReminderNaturalText(rawInput, today), [rawInput, today]);
  const hasManualAt = Boolean(at);
  const hasManualRepeat = repeat !== 'none';
  const effectiveDueAt = hasManualAt ? new Date(`${at}:00-03:00`).toISOString() : parsed.dueAt;
  const effectiveRepeat: ReminderRepeat = effectiveDueAt
    ? hasManualRepeat
      ? repeat
      : parsed.repeat
    : 'none';
  const hasParsedExtras = !hasManualAt && (Boolean(parsed.dueAt) || parsed.repeat !== 'none');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!rawInput.trim()) return;
    const finalTitle = hasParsedExtras ? parsed.title : rawInput.trim();
    create.mutate(
      {
        title: finalTitle,
        notes: notes.trim() || null,
        dueAt: effectiveDueAt,
        repeat: effectiveRepeat,
      },
      {
        onSuccess: () => {
          setRawInput('');
          setNotes('');
          setAt('');
          setRepeat('none');
          setShowOptions(false);
          toast({
            text: effectiveDueAt
              ? 'Lembrete criado. Você recebe um aviso no horário.'
              : 'Item adicionado ao checklist.',
          });
        },
      },
    );
  };

  const addSuggestion = (s: ReminderSuggestion) => {
    create.mutate(
      { title: s.title, notes: s.notes, dueAt: s.dueAt, repeat: s.repeat },
      { onSuccess: () => toast({ text: `"${s.title}" adicionado.` }) },
    );
  };

  const startEdit = (r: Reminder) => {
    setEditingId(r.id);
    setEditTitle(r.title);
    setEditNotes(r.notes ?? '');
    setEditAt(toLocalInputValue(r.dueAt));
    setEditRepeat(r.repeat);
  };

  const saveEdit = (e: FormEvent, id: string) => {
    e.preventDefault();
    if (!editTitle.trim()) return;
    const nextDue = editAt ? new Date(`${editAt}:00-03:00`).toISOString() : null;
    update.mutate(
      {
        id,
        title: editTitle.trim(),
        notes: editNotes.trim() || null,
        dueAt: nextDue,
        repeat: nextDue ? editRepeat : 'none',
      },
      {
        onSuccess: () => {
          setEditingId(null);
          toast({ text: 'Lembrete atualizado.' });
        },
      },
    );
  };

  const items = list.data ?? [];
  const pending = items.filter((r) => !r.done);
  const doneItems = items.filter((r) => r.done);
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const isOverdue = (r: Reminder) => Boolean(r.dueAt && new Date(r.dueAt).getTime() < nowMs);
  const isToday = (r: Reminder) => Boolean(r.dueAt && spDateOf(r.dueAt) === today && !isOverdue(r));
  const isUpcoming = (r: Reminder) =>
    Boolean(r.dueAt && spDateOf(r.dueAt) > today && !isOverdue(r));

  const overdueCount = pending.filter(isOverdue).length;
  const scheduledCount = pending.filter((r) => Boolean(r.dueAt)).length;
  const checklistCount = pending.filter((r) => !r.dueAt).length;

  const filteredPending = pending.filter((r) => {
    if (filter === 'overdue') return isOverdue(r);
    if (filter === 'scheduled') return Boolean(r.dueAt);
    if (filter === 'checklist') return !r.dueAt;
    return true;
  });

  const groups: { key: string; title: string; items: Reminder[]; danger?: boolean }[] = [
    { key: 'overdue', title: 'Atrasados', items: filteredPending.filter(isOverdue), danger: true },
    { key: 'today', title: 'Hoje', items: filteredPending.filter(isToday) },
    { key: 'upcoming', title: 'Próximos', items: filteredPending.filter(isUpcoming) },
    {
      key: 'checklist',
      title: 'Checklist sem data',
      items: filteredPending.filter((r) => !r.dueAt),
    },
  ].filter((g) => g.items.length > 0);

  const visibleSuggestions = (suggestionsQuery.data ?? []).filter(
    (s) => !dismissedIds.includes(s.id),
  );

  const mutError = create.error ?? update.error ?? remove.error ?? clearDone.error;

  const renderRow = (r: Reminder) => {
    if (editingId === r.id) {
      return (
        <li key={r.id} className="reminder-edit">
          <form className="form" onSubmit={(e) => saveEdit(e, r.id)}>
            <div className="field">
              <label htmlFor={`edit-t-${r.id}`}>Título</label>
              <input
                id={`edit-t-${r.id}`}
                className="input"
                maxLength={200}
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor={`edit-n-${r.id}`}>Observação</label>
              <input
                id={`edit-n-${r.id}`}
                className="input"
                maxLength={500}
                placeholder="Detalhes opcionais"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor={`edit-a-${r.id}`}>Data e hora</label>
                <input
                  id={`edit-a-${r.id}`}
                  type="datetime-local"
                  className="input"
                  value={editAt}
                  onChange={(e) => setEditAt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor={`edit-r-${r.id}`}>Repetir</label>
                <SelectMenu
                  id={`edit-r-${r.id}`}
                  ariaLabel="Repetir"
                  value={editRepeat}
                  disabled={!editAt}
                  onChange={(val) => setEditRepeat(val as ReminderRepeat)}
                  options={(Object.keys(REPEAT_LABEL) as ReminderRepeat[]).map((rep) => ({
                    value: rep,
                    label: REPEAT_LABEL[rep],
                  }))}
                />
              </div>
            </div>
            <div className="reminder-edit__actions">
              <button
                type="submit"
                className="btn btn--primary"
                disabled={!editTitle.trim() || update.isPending}
              >
                <Check size={16} aria-hidden="true" />
                Salvar
              </button>
              <button type="button" className="btn btn--ghost" onClick={() => setEditingId(null)}>
                Cancelar
              </button>
            </div>
          </form>
        </li>
      );
    }

    const overdue = !r.done && isOverdue(r);
    return (
      <li key={r.id} className={r.done ? 'row-link reminder reminder--done' : 'row-link reminder'}>
        <label className="toggle reminder__check">
          <input
            type="checkbox"
            checked={r.done}
            disabled={update.isPending}
            aria-label={r.done ? `Reabrir ${r.title}` : `Concluir ${r.title}`}
            onChange={(e) =>
              update.mutate(
                { id: r.id, done: e.target.checked },
                {
                  onSuccess: (next) => {
                    if (e.target.checked && !next.done && next.dueAt) {
                      toast({ text: `Feito. Próximo aviso: ${when(next.dueAt)}.` });
                    }
                  },
                },
              )
            }
          />
          <span>
            <strong>{r.title}</strong>
            {r.notes && <span className="muted reminder__notes">{r.notes}</span>}
            {r.dueAt && (
              <span
                className={overdue ? 'reminder__meta reminder__meta--late' : 'muted reminder__meta'}
              >
                <CalendarClock size={13} aria-hidden="true" />
                {overdue ? 'Atrasado · ' : ''}
                {when(r.dueAt)}
                {r.repeat !== 'none' ? ` · ${REPEAT_LABEL[r.repeat].toLowerCase()}` : ''}
              </span>
            )}
          </span>
        </label>
        <div className="reminder__actions">
          {!r.done && (
            <button
              type="button"
              className="icon-btn"
              aria-label={`Editar ${r.title}`}
              onClick={() => startEdit(r)}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label={`Apagar ${r.title}`}
            disabled={remove.isPending}
            onClick={() => {
              if (!window.confirm(`Remover o lembrete "${r.title}"?`)) return;
              remove.mutate(r.id);
            }}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </div>
      </li>
    );
  };

  return (
    <>
      <PageHeader title="Lembretes e checklist" back="/mais" />

      {visibleSuggestions.length > 0 && (
        <section className="card card--pad form reminder-suggestions" aria-label="Sugestões">
          <div className="reminder-suggestions__head">
            <h2>
              <Sparkles size={16} aria-hidden="true" /> Sugestões para você
            </h2>
            <span className="muted">Com base no seu espaço</span>
          </div>
          <ul className="reminder-suggestions__list">
            {visibleSuggestions.map((s) => (
              <li key={s.id} className="reminder-suggestion">
                <div className="reminder-suggestion__body">
                  <strong>{s.title}</strong>
                  {s.notes && <span className="muted">{s.notes}</span>}
                  <Link className="reminder-suggestion__link" to={s.link}>
                    Abrir tela
                  </Link>
                </div>
                <div className="reminder-suggestion__actions">
                  <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={create.isPending}
                    onClick={() => addSuggestion(s)}
                  >
                    <Plus size={15} aria-hidden="true" />
                    Adicionar
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Dispensar ${s.title}`}
                    onClick={() => setDismissedIds((prev) => [...prev, s.id])}
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <form className="card card--pad form" onSubmit={submit}>
        {mutError && (
          <p className="alert alert--error" role="alert">
            {errorText(mutError)}
          </p>
        )}
        <div className="field">
          <label htmlFor="r-title">Adicionar lembrete ou item</label>
          <input
            id="r-title"
            className="input"
            maxLength={200}
            placeholder="Ex.: Pagar IPVA dia 15/01 às 10h todo ano"
            value={rawInput}
            onChange={(e) => setRawInput(e.target.value)}
          />
          {hasParsedExtras && rawInput.trim().length > 0 && (
            <div className="reminder-preview" aria-live="polite">
              <span className="muted">Entendi:</span>
              <span className="reminder-pill">{parsed.title}</span>
              {parsed.dueAt && (
                <span className="reminder-pill reminder-pill--accent">
                  <CalendarClock size={12} aria-hidden="true" />
                  {when(parsed.dueAt)}
                </span>
              )}
              {parsed.repeat !== 'none' && (
                <span className="reminder-pill reminder-pill--accent">
                  <Repeat size={12} aria-hidden="true" />
                  {REPEAT_LABEL[parsed.repeat]}
                </span>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          className="btn btn--ghost reminder-more-btn"
          aria-expanded={showOptions}
          onClick={() => setShowOptions((v) => !v)}
        >
          {showOptions ? (
            <ChevronUp size={16} aria-hidden="true" />
          ) : (
            <ChevronDown size={16} aria-hidden="true" />
          )}
          Mais opções
        </button>

        {showOptions && (
          <div className="form">
            <div className="field">
              <label htmlFor="r-notes">Observações (opcional)</label>
              <input
                id="r-notes"
                className="input"
                maxLength={500}
                placeholder="Ex.: Levar comprovante ou número da guia"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="r-at">Avisar em (opcional)</label>
                <input
                  id="r-at"
                  type="datetime-local"
                  className="input"
                  value={at}
                  onChange={(e) => setAt(e.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="r-repeat">Repetir</label>
                <SelectMenu
                  id="r-repeat"
                  ariaLabel="Repetir"
                  value={repeat}
                  disabled={!at && !parsed.dueAt}
                  onChange={(val) => setRepeat(val as ReminderRepeat)}
                  options={(Object.keys(REPEAT_LABEL) as ReminderRepeat[]).map((r) => ({
                    value: r,
                    label: REPEAT_LABEL[r],
                  }))}
                />
              </div>
            </div>
          </div>
        )}

        <button
          type="submit"
          className="btn btn--primary"
          disabled={!rawInput.trim() || create.isPending}
        >
          <Plus size={18} aria-hidden="true" />
          Adicionar
        </button>
      </form>

      {list.isPending && <div className="skeleton" style={{ height: 200 }} />}
      {list.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(list.error)}
        </p>
      )}

      {list.isSuccess && (pending.length > 0 || doneItems.length > 0) && (
        <div className="reminder-chips" role="tablist" aria-label="Filtrar lembretes">
          {(
            [
              ['pending', `Pendentes (${pending.length})`],
              ['overdue', `Atrasados (${overdueCount})`],
              ['scheduled', `Com horário (${scheduledCount})`],
              ['checklist', `Sem data (${checklistCount})`],
            ] as [FilterKey, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              className={filter === key ? 'chip chip--active' : 'chip'}
              onClick={() => setFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {list.isSuccess && filteredPending.length === 0 && doneItems.length === 0 && (
        <section className="card empty">
          <ListChecks size={40} strokeWidth={1.5} aria-hidden="true" />
          <h2>Nada pendente</h2>
          <p className="muted">
            Escreva algo como "Pagar boleto amanhã às 10h" ou adicione um item simples.
          </p>
        </section>
      )}

      {list.isSuccess && filteredPending.length === 0 && doneItems.length > 0 && (
        <section className="card empty">
          <ListChecks size={36} strokeWidth={1.5} aria-hidden="true" />
          <h2>Nenhum item neste filtro</h2>
          <p className="muted">Troque o filtro acima ou veja seus itens concluídos abaixo.</p>
        </section>
      )}

      {groups.map((group) => (
        <section key={group.key} className="reminder-group">
          <h2 className={group.danger ? 'reminder-group__title expense' : 'reminder-group__title'}>
            {group.title} ({group.items.length})
          </h2>
          <ul className="list card">{group.items.map(renderRow)}</ul>
        </section>
      ))}

      {doneItems.length > 0 && (
        <section className="reminder-done-section">
          <div className="reminder-done-section__head">
            <button
              type="button"
              className="btn btn--ghost"
              aria-expanded={showDone}
              onClick={() => setShowDone((v) => !v)}
            >
              {showDone ? (
                <ChevronUp size={16} aria-hidden="true" />
              ) : (
                <ChevronDown size={16} aria-hidden="true" />
              )}
              Concluídos ({doneItems.length})
            </button>
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              disabled={clearDone.isPending}
              onClick={() => {
                if (!window.confirm('Limpar todos os itens concluídos?')) return;
                clearDone.mutate();
              }}
            >
              <Trash2 size={15} aria-hidden="true" />
              Limpar concluídos
            </button>
          </div>
          {showDone && <ul className="list card">{doneItems.map(renderRow)}</ul>}
        </section>
      )}
    </>
  );
}
