import { addYearMonths } from '@finapp/core';
import type { InstallmentPlanDetail, UpdateInstallmentPlanBody } from '@finapp/shared';
import { AlertTriangle, Pencil } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { monthLabel } from '../../lib/dates';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import {
  useCategories,
  useInstallmentPlan,
  useInvoices,
  usePlanAction,
  useUpdatePlan,
  useUpdatePlanPreview,
} from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';
import { INVOICE_STATUS_LABEL } from './CardsPage';

const STATUS: Record<string, string> = {
  active: 'Ativo',
  finished: 'Quitado',
  cancelled: 'Cancelado',
};

function EditPlanForm({ plan, onDone }: { plan: InstallmentPlanDetail; onDone: () => void }) {
  const categories = useCategories();
  const invoices = useInvoices(plan.cardId ?? undefined);
  const update = useUpdatePlan(plan.id);
  const preview = useUpdatePlanPreview(plan.id);
  const toast = useToast();
  const { hidden } = useHiddenValues();

  const firstEntry = plan.entries[0];
  const initialFutureAmount = plan.next?.amount ?? plan.entries.at(-1)?.amount ?? 0;
  const [description, setDescription] = useState(plan.description);
  const [categoryId, setCategoryId] = useState(plan.categoryId ?? '');
  const [futureAmount, setFutureAmount] = useState(initialFutureAmount);
  const [anchorNumber, setAnchorNumber] = useState(
    firstEntry?.installmentNumber ?? plan.startInstallment,
  );
  const currentMonthOf = (n: number) =>
    plan.entries.find((e) => e.installmentNumber === n)?.invoiceMonth ?? '';
  const [anchorMonth, setAnchorMonth] = useState(currentMonthOf(anchorNumber));
  const [confirmedPaid, setConfirmedPaid] = useState(false);

  const expenseCategories = (categories.data ?? []).filter(
    (c) => c.kind === 'expense' && !c.isSystem && !c.archived,
  );
  const invoiceList = [...(invoices.data?.items ?? [])].reverse();
  const monthOptions = (() => {
    const map = new Map(invoiceList.map((i) => [i.referenceMonth, i]));
    const base = anchorMonth || plan.next?.invoiceMonth || '';
    if (base) {
      for (const offset of [-3, -2, -1, 0, 1, 2, 3]) {
        const ym = addYearMonths(base, offset);
        if (!map.has(ym)) map.set(ym, undefined as never);
      }
    }
    return [...map.keys()]
      .sort()
      .map((ym) => ({ ym, info: invoiceList.find((i) => i.referenceMonth === ym) }));
  })();

  const anchorChanged = Boolean(
    plan.cardId && anchorMonth && anchorMonth !== currentMonthOf(anchorNumber),
  );
  const amountChanged = futureAmount > 0 && futureAmount !== initialFutureAmount;

  const buildPatch = (): UpdateInstallmentPlanBody => ({
    ...(description.trim() && description.trim() !== plan.description
      ? { description: description.trim() }
      : {}),
    ...((categoryId || null) !== plan.categoryId ? { categoryId: categoryId || null } : {}),
    ...(amountChanged ? { futureAmount } : {}),
    ...(anchorChanged ? { anchor: { number: anchorNumber, invoiceMonth: anchorMonth } } : {}),
  });

  const patch = buildPatch();
  const hasChanges = Object.keys(patch).length > 0;
  const needsPreview = Boolean(plan.cardId && (anchorChanged || amountChanged));
  const previewData = preview.data;

  return (
    <form
      className="card card--pad form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!hasChanges) {
          onDone();
          return;
        }
        if (needsPreview && !previewData) {
          preview.mutate(patch);
          return;
        }
        if (previewData?.paidWarning && !confirmedPaid) return;
        update.mutate(patch, {
          onSuccess: () => {
            toast({ text: 'Parcelamento atualizado.' });
            onDone();
          },
        });
      }}
    >
      <h3>Editar parcelamento</h3>
      {(update.isError || preview.isError) && (
        <p className="alert alert--error" role="alert">
          {errorText(update.error ?? preview.error)}
        </p>
      )}
      <div className="field">
        <label htmlFor="edit-plan-desc">Descrição</label>
        <input
          id="edit-plan-desc"
          className="input"
          value={description}
          maxLength={120}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="edit-plan-cat">Categoria</label>
        <SelectMenu
          id="edit-plan-cat"
          searchable
          ariaLabel="Categoria"
          title="Categoria"
          value={categoryId}
          onChange={setCategoryId}
          options={[
            { value: '', label: 'Sem categoria' },
            ...expenseCategories.map((c) => ({ value: c.id, label: c.name })),
          ]}
        />
      </div>
      {initialFutureAmount > 0 && (
        <div className="field">
          <label htmlFor="edit-plan-amt">
            Valor das parcelas {plan.cardId ? 'abertas e futuras' : 'ainda previstas'}
          </label>
          <MoneyInput
            id="edit-plan-amt"
            value={futureAmount}
            onChange={(v) => {
              setFutureAmount(v);
              preview.reset();
              setConfirmedPaid(false);
            }}
          />
        </div>
      )}
      {plan.cardId && plan.entries.length > 0 && (
        <div className="stack">
          <h4>Corrigir posição nas faturas</h4>
          <p className="muted">
            Informe em qual fatura real do banco aparece uma das parcelas; as demais acompanham mês
            a mês.
          </p>
          <div className="field-row">
            <div className="field">
              <label htmlFor="edit-anchor-num">A parcela</label>
              <SelectMenu
                id="edit-anchor-num"
                ariaLabel="A parcela"
                title="Qual parcela"
                value={String(anchorNumber)}
                onChange={(val) => {
                  const next = Number(val);
                  setAnchorNumber(next);
                  setAnchorMonth(currentMonthOf(next));
                  preview.reset();
                  setConfirmedPaid(false);
                }}
                options={plan.entries.map((entry) => ({
                  value: String(entry.installmentNumber ?? 1),
                  label: `${entry.installmentNumber}ª de ${plan.installments}`,
                }))}
              />
            </div>
            <div className="field">
              <label htmlFor="edit-anchor-month">Está na fatura de</label>
              <SelectMenu
                id="edit-anchor-month"
                ariaLabel="Está na fatura de"
                title="Fatura"
                value={anchorMonth}
                onChange={(val) => {
                  setAnchorMonth(val);
                  preview.reset();
                  setConfirmedPaid(false);
                }}
                options={monthOptions.map(({ ym, info }) => ({
                  value: ym,
                  label: monthLabel(ym),
                  ...(info
                    ? {
                        subtitle: `vence ${formatDate(info.dueDate)} (${(INVOICE_STATUS_LABEL[info.status] ?? info.status).toLowerCase()})`,
                      }
                    : {}),
                }))}
              />
            </div>
          </div>
        </div>
      )}

      {previewData && previewData.impacts.length > 0 && (
        <div className="stack">
          <h4>Impacto nas faturas</h4>
          {previewData.paidWarning && (
            <p className="alert alert--icon" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <span>
                Uma ou mais faturas <strong>já pagas</strong> vão mudar de total. Confira abaixo
                antes de confirmar.
              </span>
            </p>
          )}
          <dl className="invoice-head__rows">
            {previewData.impacts.map((imp) => (
              <div key={imp.referenceMonth}>
                <dt>
                  {monthLabel(imp.referenceMonth)}{' '}
                  <span className={`pill pill--${imp.status}`}>
                    {INVOICE_STATUS_LABEL[imp.status] ?? imp.status}
                  </span>
                </dt>
                <dd className="num">
                  {money(imp.beforeTotal, hidden)} → {money(imp.afterTotal, hidden)}
                </dd>
              </div>
            ))}
          </dl>
          {previewData.paidWarning && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={confirmedPaid}
                onChange={(e) => setConfirmedPaid(e.target.checked)}
              />
              <span>Confirmo alterar faturas já pagas.</span>
            </label>
          )}
        </div>
      )}

      <div className="form-actions">
        <button type="button" className="btn" onClick={onDone}>
          Cancelar
        </button>
        {needsPreview && !previewData ? (
          <button
            type="submit"
            className="btn btn--primary"
            disabled={!hasChanges || preview.isPending}
          >
            {preview.isPending ? 'Calculando…' : 'Ver impacto nas faturas'}
          </button>
        ) : (
          <button
            type="submit"
            className="btn btn--primary"
            disabled={
              !hasChanges || update.isPending || Boolean(previewData?.paidWarning && !confirmedPaid)
            }
          >
            {update.isPending ? 'Salvando…' : 'Salvar alterações'}
          </button>
        )}
      </div>
    </form>
  );
}

export function PlanPage() {
  const { id = '' } = useParams();
  const plan = useInstallmentPlan(id);
  const action = usePlanAction(id);
  const toast = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const { hidden } = useHiddenValues();
  const [editing, setEditing] = useState(false);
  const [count, setCount] = useState(1);
  const [rate, setRate] = useState('');
  const [refund, setRefund] = useState(false);

  if (plan.isPending) return <div className="skeleton" style={{ height: 420 }} />;
  if (plan.isError || !plan.data) {
    return (
      <>
        <PageHeader title="Parcelamento" back="/cartoes" />
        <p className="alert alert--error" role="alert">
          {errorText(plan.error)}
        </p>
      </>
    );
  }
  const p = plan.data;
  const back = p.cardId ? `/cartoes?cartao=${p.cardId}` : '/parcelamentos';
  const goBack = () => (location.key !== 'default' ? navigate(-1) : navigate(back));
  const done = p.summary.paidCount + (p.startInstallment - 1);
  const remainingCount = p.summary.remainingCount;
  const maxAnticipate = Math.max(1, remainingCount - 1);
  const safeCount = Math.min(count, maxAnticipate);
  const rateNumber = Number(rate.replace(',', '.'));
  const validRate = rate === '' || (rateNumber >= 0 && rateNumber < 100);

  return (
    <>
      <PageHeader
        title={p.description}
        back={back}
        action={
          p.status !== 'cancelled' ? (
            <button type="button" className="btn btn--ghost" onClick={() => setEditing((v) => !v)}>
              <Pencil size={16} aria-hidden="true" />
              {editing ? 'Fechar' : 'Editar'}
            </button>
          ) : undefined
        }
      />
      <section className="card card--pad form" aria-label="Resumo">
        <div className="invoice-head__top">
          <span className={`pill pill--${p.status}`}>{STATUS[p.status]}</span>
          <span className="muted">
            {p.installments}x, total {money(p.totalAmount, hidden)}
          </span>
        </div>
        <span
          className="progress progress--large"
          role="progressbar"
          aria-label={`${done} de ${p.installments} parcelas pagas`}
          aria-valuemin={0}
          aria-valuemax={p.installments}
          aria-valuenow={done}
        >
          <span style={{ width: `${(done / p.installments) * 100}%` }} />
        </span>
        <dl className="invoice-head__rows">
          <div>
            <dt>Pagas</dt>
            <dd className="num">
              {done} de {p.installments}
            </dd>
          </div>
          <div>
            <dt>
              Já pago
              {p.startInstallment > 1 ? ` (${p.startInstallment - 1} antes de cadastrar)` : ''}
            </dt>
            <dd className="num">{money(p.totalAmount - p.summary.remainingAmount, hidden)}</dd>
          </div>
          <div>
            <dt>Falta</dt>
            <dd className="num">{money(p.summary.remainingAmount, hidden)}</dd>
          </div>
        </dl>
      </section>

      {editing && <EditPlanForm plan={p} onDone={() => setEditing(false)} />}

      <section className="stack" aria-labelledby="installments-title">
        <h2 id="installments-title">Parcelas</h2>
        <ul className="list card">
          {p.entries.map((e) => {
            const href =
              e.invoiceMonth && p.cardId
                ? `/cartoes?cartao=${p.cardId}&mes=${e.invoiceMonth}`
                : `/lancamentos/${e.id}`;
            return (
              <li key={e.id}>
                <Link to={href} className="row-link">
                  <span className="row-link__main">
                    <span className="row-link__title">
                      {e.installmentNumber}/{p.installments}
                      {e.anticipated ? ', antecipada' : ''}
                    </span>
                    <span className="row-link__meta">
                      {e.invoiceMonth
                        ? `Fatura de ${monthLabel(e.invoiceMonth)}`
                        : formatDate(e.date)}
                      {' · '}
                      {e.status === 'settled' ? 'Efetivada' : 'Prevista'}
                    </span>
                  </span>
                  <strong className="num">{money(e.amount, hidden)}</strong>
                </Link>
              </li>
            );
          })}
        </ul>
      </section>

      {action.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(action.error)}
        </p>
      )}

      {p.status === 'active' && p.cardId && remainingCount > 1 && (
        <form
          className="card card--pad form"
          onSubmit={(e) => {
            e.preventDefault();
            action.mutate(
              {
                action: 'anticipate',
                body: {
                  count: safeCount,
                  ...(rate !== '' ? { discount: { monthlyRate: rateNumber / 100 } } : {}),
                },
              },
              {
                onSuccess: (r) =>
                  toast({
                    text: r.discount
                      ? `${safeCount} parcela(s) antecipada(s), desconto de ${money(r.discount)}.`
                      : `${safeCount} parcela(s) antecipada(s) para a fatura aberta.`,
                  }),
              },
            );
          }}
        >
          <h3>Antecipar parcelas</h3>
          <p className="muted">
            As últimas parcelas vão para a fatura aberta. Com a taxa do banco, o FinApp calcula o
            desconto (arredondado para baixo).
          </p>
          <div className="field">
            <label htmlFor="anticipate-count">Quantas</label>
            <SelectMenu
              id="anticipate-count"
              ariaLabel="Quantas parcelas antecipar"
              title="Quantas parcelas"
              value={String(safeCount)}
              onChange={(val) => setCount(Number(val))}
              options={Array.from({ length: maxAnticipate }, (_, i) => i + 1).map((n) => ({
                value: String(n),
                label: String(n),
              }))}
            />
          </div>
          <div className="field">
            <label htmlFor="anticipate-rate">Taxa mensal de desconto (%, opcional)</label>
            <input
              id="anticipate-rate"
              className="input num"
              inputMode="decimal"
              placeholder="Ex.: 1,99"
              aria-invalid={!validRate}
              value={rate}
              onChange={(e) => setRate(e.target.value)}
            />
          </div>
          <button type="submit" className="btn" disabled={action.isPending || !validRate}>
            Antecipar {safeCount} parcela(s)
          </button>
        </form>
      )}

      {p.status === 'active' && (
        <section className="card card--pad form" aria-label="Cancelar parcelamento">
          {p.cardId && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={refund}
                onChange={(e) => setRefund(e.target.checked)}
              />
              <span>
                <strong>O banco vai devolver as parcelas já cobradas</strong>
                <span className="muted">Vira um estorno na fatura aberta.</span>
              </span>
            </label>
          )}
          <button
            type="button"
            className="btn btn--danger"
            disabled={action.isPending}
            onClick={() => {
              if (!window.confirm(`Cancelar o parcelamento "${p.description}"?`)) return;
              action.mutate(
                { action: 'cancel', body: { refundBilled: refund } },
                {
                  onSuccess: () => {
                    toast({ text: 'Parcelamento cancelado.' });
                    goBack();
                  },
                },
              );
            }}
          >
            Cancelar parcelamento
          </button>
        </section>
      )}
      {p.next?.invoiceMonth && (
        <p className="muted">Próxima parcela na fatura de {monthLabel(p.next.invoiceMonth)}.</p>
      )}
    </>
  );
}
