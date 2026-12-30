import type { Account, BalanceCheck, CatchUpStatus } from '@finapp/shared';
import {
  AlertTriangle,
  CheckCircle2,
  CreditCard,
  FileUp,
  Landmark,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, spacePath } from '../../lib/api';
import { useSpaceId } from '../../lib/queries';
import { BalanceCheckCard } from '../../components/BalanceCheckCard';
import { AiLoadingBanner } from '../../components/AiLoadingBanner';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { monthLabel } from '../../lib/dates';
import { formatDate, money } from '../../lib/format';
import { useHiddenValues } from '../../lib/hidden-values';
import {
  useAccounts,
  useCatchUp,
  useCatchUpSettleBatch,
  useDeleteTransaction,
  useImport,
  usePayAnyInvoice,
  useSettleTransaction,
  useUpdateTransaction,
} from '../../lib/queries';
import { errorText } from '../transactions/EntryForm';

const STEPS = [
  { id: 1, label: '1. Ordem' },
  { id: 2, label: '2. Cartões' },
  { id: 3, label: '3. Contas' },
  { id: 4, label: '4. Vencidos' },
  { id: 5, label: '5. Variáveis' },
  { id: 6, label: '6. Conferência' },
] as const;

type PlannedRow = CatchUpStatus['overdueByMonth'][number]['items'][number];
type UnpaidInvoice = CatchUpStatus['unpaidInvoices'][number];

function InvoiceCatchUpItem({
  inv,
  accounts,
  today,
}: {
  inv: UnpaidInvoice;
  accounts: Account[];
  today: string;
}) {
  const { hidden } = useHiddenValues();
  const toast = useToast();
  const pay = usePayAnyInvoice();
  const [mode, setMode] = useState<'idle' | 'full' | 'partial'>('idle');
  const [accountId, setAccountId] = useState(inv.paymentAccountId ?? accounts[0]?.id ?? '');
  const [date, setDate] = useState(inv.dueDate <= today ? inv.dueDate : today);
  const [amount, setAmount] = useState(inv.remaining);
  const [manualReflected, setManualReflected] = useState<boolean | null>(null);

  const selectedAccount = accounts.find((a) => a.id === accountId);
  const isBeforeAccountStart = Boolean(selectedAccount && date < selectedAccount.initialDate);
  const alreadyReflectedInBalance = manualReflected ?? isBeforeAccountStart;
  const importedCount = inv.importedItemsCount ?? 0;

  const submit = () => {
    if (!accountId) return;
    pay.mutate(
      {
        cardId: inv.cardId,
        month: inv.referenceMonth,
        accountId,
        amount: mode === 'full' ? inv.remaining : amount,
        date,
        ...(alreadyReflectedInBalance ? { alreadyReflectedInBalance: true } : {}),
      },
      {
        onSuccess: () => {
          toast({
            text: alreadyReflectedInBalance
              ? `Fatura de ${inv.cardName} (${monthLabel(inv.referenceMonth)}) baixada sem alterar o saldo.`
              : `Pagamento de ${inv.cardName} (${monthLabel(inv.referenceMonth)}) registrado.`,
          });
          setManualReflected(null);
          setMode('idle');
        },
      },
    );
  };

  return (
    <li className="card card--pad stack">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <strong>
            {inv.cardName} · {monthLabel(inv.referenceMonth)}
          </strong>
          <p className="muted">
            Venceu em {formatDate(inv.dueDate)}
            {inv.paid > 0 ? ` · já pago ${money(inv.paid, hidden)}` : ''}
          </p>
          {importedCount > 0 && (
            <div className="catchup-badge-row">
              <span className="catchup-badge-imported">
                <CheckCircle2 size={13} aria-hidden="true" />
                Fatura importada ({importedCount} {importedCount === 1 ? 'item' : 'itens'}
                {inv.lastImportedAt ? ` · ${formatDate(inv.lastImportedAt)}` : ''})
              </span>
            </div>
          )}
        </div>
        <strong className="num expense">{money(inv.remaining, hidden)}</strong>
      </div>
      {mode === 'idle' ? (
        <div className="form-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={accounts.length === 0}
            onClick={() => {
              setAmount(inv.remaining);
              setManualReflected(null);
              setMode('full');
            }}
          >
            Paguei tudo
          </button>
          <button
            type="button"
            className="btn"
            disabled={accounts.length === 0}
            onClick={() => {
              setAmount(inv.remaining);
              setManualReflected(true);
              setMode('full');
            }}
          >
            Já está paga (só baixar)
          </button>
          <button
            type="button"
            className="btn"
            disabled={accounts.length === 0}
            onClick={() => {
              setAmount(inv.remaining);
              setManualReflected(null);
              setMode('partial');
            }}
          >
            Paguei parte
          </button>
          <Link
            to={`/importar?cartao=${inv.cardId}&mes=${inv.referenceMonth}&retorno=${encodeURIComponent('/em-dia?passo=2')}`}
            className="btn btn--ghost"
          >
            <FileUp size={16} aria-hidden="true" />
            {importedCount > 0 ? 'Reimportar fatura' : 'Importar fatura'}
          </Link>
          <Link
            to={`/cartoes?cartao=${inv.cardId}&mes=${inv.referenceMonth}`}
            className="btn btn--ghost"
          >
            <CreditCard size={16} aria-hidden="true" />
            Ver fatura
          </Link>
        </div>
      ) : (
        <div className="form">
          {pay.isError && (
            <p className="alert alert--error" role="alert">
              {errorText(pay.error)}
            </p>
          )}
          <div className="field-row">
            <div className="field">
              <label htmlFor={`pay-acc-${inv.cardId}-${inv.referenceMonth}`}>Conta</label>
              <SelectMenu
                id={`pay-acc-${inv.cardId}-${inv.referenceMonth}`}
                ariaLabel="Conta"
                value={accountId}
                onChange={(val) => {
                  setAccountId(val);
                  setManualReflected(null);
                }}
                options={accounts.map((a) => ({ value: a.id, label: a.name }))}
              />
            </div>
            <div className="field">
              <label htmlFor={`pay-date-${inv.cardId}-${inv.referenceMonth}`}>Data</label>
              <input
                id={`pay-date-${inv.cardId}-${inv.referenceMonth}`}
                type="date"
                className="input"
                value={date}
                max={today}
                onChange={(e) => {
                  if (e.target.value) {
                    setDate(e.target.value);
                    setManualReflected(null);
                  }
                }}
              />
            </div>
          </div>
          {mode === 'partial' && (
            <div className="field">
              <label htmlFor={`pay-amt-${inv.cardId}-${inv.referenceMonth}`}>Valor pago</label>
              <MoneyInput
                id={`pay-amt-${inv.cardId}-${inv.referenceMonth}`}
                value={amount}
                onChange={setAmount}
              />
            </div>
          )}
          <label className="toggle" htmlFor={`pay-hist-${inv.cardId}-${inv.referenceMonth}`}>
            <input
              id={`pay-hist-${inv.cardId}-${inv.referenceMonth}`}
              type="checkbox"
              checked={alreadyReflectedInBalance}
              onChange={(e) => setManualReflected(e.target.checked)}
            />
            <span>
              Já foi paga / já está refletida no saldo (só dar baixa na fatura, sem mexer no saldo)
            </span>
          </label>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={pay.isPending || !accountId || amount <= 0}
              onClick={submit}
            >
              {pay.isPending ? 'Registrando…' : 'Confirmar pagamento'}
            </button>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setManualReflected(null);
                setMode('idle');
              }}
            >
              Cancelar
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function PlannedCatchUpRow({ item, today }: { item: PlannedRow; today: string }) {
  const { hidden } = useHiddenValues();
  const toast = useToast();
  const settle = useSettleTransaction();
  const update = useUpdateTransaction(item.id);
  const del = useDeleteTransaction();
  const [editing, setEditing] = useState<'none' | 'confirm' | 'reschedule'>('none');
  const [amount, setAmount] = useState(item.amount);
  const [date, setDate] = useState(item.date);
  const isIncome = item.type === 'income' || item.type === 'transfer_in';
  const busy = settle.isPending || update.isPending || del.isPending;
  const rowError = settle.error ?? update.error ?? del.error;

  return (
    <li className="card card--pad stack">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <strong>{item.description}</strong>
          <p className="muted">
            {formatDate(item.date)} · {item.accountName}
            {item.estimated ? ' · valor estimado' : ''}
          </p>
        </div>
        <strong className={`num ${isIncome ? 'income' : 'expense'}`}>
          {money(isIncome ? item.amount : -item.amount, hidden, true)}
        </strong>
      </div>
      {rowError && (
        <p className="alert alert--error" role="alert">
          {errorText(rowError)}
        </p>
      )}
      {editing === 'none' && (
        <div className="form-actions">
          <button
            type="button"
            className="btn btn--primary"
            disabled={busy}
            onClick={() => setEditing('confirm')}
          >
            Confirmar
          </button>
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => {
              setDate(today);
              setEditing('reschedule');
            }}
          >
            Mudar data
          </button>
          <button
            type="button"
            className="btn btn--ghost"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Remover "${item.description}" (não aconteceu)?`)) return;
              del.mutate(item.id, {
                onSuccess: () => toast({ text: `"${item.description}" removido.` }),
              });
            }}
          >
            Não aconteceu
          </button>
        </div>
      )}
      {editing === 'confirm' && (
        <div className="form">
          <div className="field-row">
            <div className="field">
              <label htmlFor={`cu-amt-${item.id}`}>Valor real</label>
              <MoneyInput id={`cu-amt-${item.id}`} value={amount} onChange={setAmount} />
            </div>
            <div className="field">
              <label htmlFor={`cu-dt-${item.id}`}>Data</label>
              <input
                id={`cu-dt-${item.id}`}
                type="date"
                className="input"
                value={date}
                max={today}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || amount <= 0}
              onClick={() =>
                settle.mutate(
                  { id: item.id, amount, date },
                  {
                    onSuccess: () => {
                      toast({ text: `"${item.description}" confirmado.` });
                      setEditing('none');
                    },
                  },
                )
              }
            >
              Salvar como pago
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setEditing('none')}>
              Cancelar
            </button>
          </div>
        </div>
      )}
      {editing === 'reschedule' && (
        <div className="form">
          <div className="field">
            <label htmlFor={`cu-res-${item.id}`}>Nova data prevista</label>
            <input
              id={`cu-res-${item.id}`}
              type="date"
              className="input"
              value={date}
              onChange={(e) => e.target.value && setDate(e.target.value)}
            />
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || !date}
              onClick={() =>
                update.mutate(
                  { date },
                  {
                    onSuccess: () => {
                      toast({ text: `Data de "${item.description}" atualizada.` });
                      setEditing('none');
                    },
                  },
                )
              }
            >
              Salvar nova data
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setEditing('none')}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function AccountBalanceRow({
  account,
  status,
  today,
  showImportLink,
}: {
  account: Account;
  status: CatchUpStatus['accounts'][number];
  today: string;
  showImportLink: boolean;
}) {
  const { hidden } = useHiddenValues();
  const { balanceCheck } = useImport();
  const [openCheck, setOpenCheck] = useState(false);
  const [bankBalance, setBankBalance] = useState(account.balance);
  const [result, setResult] = useState<BalanceCheck | null>(null);

  const runCheck = (val: number) => {
    balanceCheck.mutate(
      { accountId: account.id, bankBalance: val, date: today },
      { onSuccess: (res) => setResult(res) },
    );
  };

  return (
    <li className="card card--pad stack">
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <strong>{account.name}</strong>
          <p className="muted">
            Última atualização: {formatDate(status.lastUpdatedAt)} (
            {status.daysStale === 0
              ? 'hoje'
              : status.daysStale === 1
                ? 'há 1 dia'
                : `há ${status.daysStale} dias`}
            )
            {status.lastReconciledAt
              ? ` · conferido em ${formatDate(status.lastReconciledAt)}`
              : ''}
          </p>
          {status.lastImportedAt && (
            <div className="catchup-badge-row">
              <span className="catchup-badge-imported">
                <CheckCircle2 size={13} aria-hidden="true" />
                Extrato importado
                {status.lastImportedDate ? ` até ${formatDate(status.lastImportedDate)}` : ''}{' '}
                (enviado em {formatDate(status.lastImportedAt)})
              </span>
            </div>
          )}
        </div>
        <strong className="num">{money(account.balance, hidden)}</strong>
      </div>
      <div className="form-actions">
        {showImportLink && (
          <Link
            to={`/importar?conta=${account.id}&retorno=${encodeURIComponent('/em-dia?passo=3')}`}
            className="btn btn--primary"
          >
            <FileUp size={16} aria-hidden="true" />
            Importar extrato desde {formatDate(status.lastUpdatedAt)}
          </Link>
        )}
        <button
          type="button"
          className={showImportLink ? 'btn' : 'btn btn--primary'}
          onClick={() => {
            setBankBalance(account.balance);
            setOpenCheck((v) => !v);
          }}
        >
          {openCheck ? 'Fechar conferência' : 'Informar saldo de hoje'}
        </button>
      </div>
      {openCheck && (
        <div className="form">
          <div className="field">
            <label htmlFor={`cu-bal-${account.id}`}>Quanto o app do banco mostra hoje?</label>
            <div className="field-row">
              <MoneyInput
                id={`cu-bal-${account.id}`}
                value={bankBalance}
                onChange={setBankBalance}
                allowNegative
                replaceOnType
              />
              <button
                type="button"
                className="btn btn--primary"
                disabled={balanceCheck.isPending}
                onClick={() => runCheck(bankBalance)}
              >
                {balanceCheck.isPending ? 'Conferindo…' : 'Conferir'}
              </button>
            </div>
          </div>
          {balanceCheck.isError && (
            <p className="alert alert--error" role="alert">
              {errorText(balanceCheck.error)}
            </p>
          )}
          {result && (
            <BalanceCheckCard
              account={account}
              check={result}
              mode="post"
              onRecheck={() => runCheck(result.bankBalance)}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** Assistente guiado "Colocar em dia" (`/em-dia`, 12.6). */
export function CatchUpPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const rawStep = Number(searchParams.get('passo') ?? '1');
  const step = rawStep >= 1 && rawStep <= 6 ? rawStep : 1;
  const setStep = (next: number) => setSearchParams({ passo: String(next) }, { replace: true });

  const toast = useToast();
  const spaceId = useSpaceId();
  const { hidden } = useHiddenValues();
  const catchUp = useCatchUp();
  const accountsQuery = useAccounts();
  const batchSettle = useCatchUpSettleBatch();
  const [aiTip, setAiTip] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);

  const askAiGuide = async () => {
    setAiLoading(true);
    try {
      const res = await api<{ source: string; summary: string }>(
        spacePath(spaceId, '/catch-up/summary-ai'),
      );
      setAiTip(res.summary);
    } catch {
      toast({ text: 'Não foi possível gerar a orientação agora.' });
    } finally {
      setAiLoading(false);
    }
  };

  if (catchUp.isPending) {
    return (
      <>
        <PageHeader title="Colocar em dia" back="/" />
        <div className="skeleton" style={{ height: 220 }} />
      </>
    );
  }
  if (catchUp.isError || !catchUp.data) {
    return (
      <>
        <PageHeader title="Colocar em dia" back="/" />
        <p className="alert alert--error" role="alert">
          {errorText(catchUp.error)}
        </p>
      </>
    );
  }

  const data = catchUp.data;
  const accountsById = new Map((accountsQuery.data ?? []).map((a) => [a.id, a]));
  const activeAccounts = accountsQuery.data ?? [];
  const staleCount = data.accounts.filter((a) => a.stale).length;

  return (
    <>
      <PageHeader title="Colocar em dia" back="/" />

      {!data.needsCatchUp ? (
        <section className="card card--pad empty" role="status">
          <CheckCircle2 size={44} className="income" aria-hidden="true" />
          <h2>Tudo em dia!</h2>
          <p className="muted">
            Suas contas estão atualizadas, sem faturas fechadas pendentes nem previstos vencidos.
          </p>
          <Link to="/" className="btn btn--primary">
            Voltar para o Início
          </Link>
        </section>
      ) : (
        <section className="card card--pad stack">
          {(() => {
            const reasons: { label: string; step: number }[] = [];
            if (data.unpaidInvoices.length > 0) {
              reasons.push({
                label: `${data.unpaidInvoices.length} ${
                  data.unpaidInvoices.length === 1
                    ? 'fatura de cartão em aberto'
                    : 'faturas de cartão em aberto'
                }`,
                step: 2,
              });
            }
            if (data.cardsWithoutPaymentAccount.length > 0) {
              reasons.push({
                label: `${data.cardsWithoutPaymentAccount.length} ${
                  data.cardsWithoutPaymentAccount.length === 1
                    ? 'cartão sem conta padrão'
                    : 'cartões sem conta padrão'
                }`,
                step: 2,
              });
            }
            if (data.overdueCount > 0) {
              reasons.push({
                label: `${data.overdueCount} ${
                  data.overdueCount === 1 ? 'previsto vencido' : 'previstos vencidos'
                }`,
                step: 4,
              });
            }
            if (data.variableEntries.length > 0) {
              reasons.push({
                label: `${data.variableEntries.length} ${
                  data.variableEntries.length === 1
                    ? 'valor estimado a confirmar'
                    : 'valores estimados a confirmar'
                }`,
                step: 5,
              });
            }
            if (data.appStaleDays >= 15 && staleCount > 0) {
              reasons.push({
                label: `${staleCount} ${
                  staleCount === 1 ? 'conta sem atualizar' : 'contas sem atualizar'
                } há mais de 15 dias`,
                step: 3,
              });
            }
            const nextAction = reasons[0];
            return (
              <>
                <p>
                  {data.appStaleDays >= 15 ? (
                    <>
                      Seu app está há <strong>{data.appStaleDays} dias</strong> sem
                      atualização.{' '}
                    </>
                  ) : null}
                  {reasons.length > 0 ? (
                    <>
                      Este botão continua aparecendo porque ainda{' '}
                      {reasons.length === 1 ? 'falta' : 'faltam'}:{' '}
                      <strong>{reasons.map((r) => r.label).join(' · ')}</strong>.
                    </>
                  ) : (
                    <>Revise suas contas e pendências para deixar tudo atualizado.</>
                  )}
                </p>
                {nextAction && (
                  <div className="form-actions">
                    <button
                      type="button"
                      className="btn btn--primary"
                      onClick={() => setStep(nextAction.step)}
                    >
                      Resolver: {nextAction.label}
                    </button>
                  </div>
                )}
              </>
            );
          })()}
          <div className="stat-row">
            <button type="button" className="stat" onClick={() => setStep(2)}>
              <span className="muted">Faturas</span>
              <strong>{data.unpaidInvoices.length}</strong>
            </button>
            <button type="button" className="stat" onClick={() => setStep(3)}>
              <span className="muted">Contas</span>
              <strong>{staleCount}</strong>
            </button>
            <button type="button" className="stat" onClick={() => setStep(4)}>
              <span className="muted">Vencidos</span>
              <strong>{data.overdueCount}</strong>
            </button>
            <button type="button" className="stat" onClick={() => setStep(5)}>
              <span className="muted">Variáveis</span>
              <strong>{data.variableEntries.length}</strong>
            </button>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--ghost"
              disabled={aiLoading}
              onClick={() => void askAiGuide()}
            >
              <Sparkles size={16} aria-hidden="true" />
              {aiLoading ? 'Analisando…' : 'Orientação da IA sobre o que falta'}
            </button>
          </div>
          {aiLoading && (
            <AiLoadingBanner
              compact
              label="Analisando suas pendências…"
              hint="Gerando um resumo do que vale priorizar agora."
            />
          )}
          {aiTip && !aiLoading && (
            <p className="alert" role="status">
              {aiTip}
            </p>
          )}
        </section>
      )}

      <nav className="chips" aria-label="Passos para colocar em dia">
        {STEPS.map((s) => (
          <button
            key={s.id}
            type="button"
            className="chip"
            aria-pressed={step === s.id}
            onClick={() => setStep(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>

      {step === 1 && (
        <section className="card card--pad stack" aria-labelledby="cu-step-1">
          <h2 id="cu-step-1">1. Ordem sugerida</h2>
          <p className="muted">
            Para evitar duplicidades e fazer o app casar transferências e pagamentos
            automaticamente, recomendamos atualizar nesta ordem:
          </p>
          <ol className="legal__body">
            <li>
              <strong>Faturas dos cartões</strong> ({data.unpaidInvoices.length} sem pagamento) —
              assim compras e parcelamentos entram primeiro.
            </li>
            <li>
              <strong>Contas de passagem / menor volume</strong> antes da{' '}
              <strong>conta principal</strong> — o app casa transferências entre suas contas e
              pagamentos de fatura sem duplicar.
            </li>
            <li>
              <strong>Previstos vencidos</strong> ({data.overdueCount}) e{' '}
              <strong>valores variáveis</strong> ({data.variableEntries.length}).
            </li>
            <li>
              <strong>Conferência final de saldo</strong> com o banco.
            </li>
          </ol>

          {data.cardsWithoutPaymentAccount.length > 0 && (
            <div className="alert stack" role="status">
              <p style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <AlertTriangle size={18} aria-hidden="true" />
                <strong>Cartões sem conta de pagamento definida:</strong>
              </p>
              <ul className="list">
                {data.cardsWithoutPaymentAccount.map((c) => (
                  <li key={c.cardId} className="row-link">
                    <span>{c.cardName}</span>
                    <Link
                      to={`/cartoes/${c.cardId}/editar?retorno=${encodeURIComponent('/em-dia?passo=1')}`}
                      className="btn btn--ghost"
                    >
                      Definir conta
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="form-actions">
            <button type="button" className="btn btn--primary" onClick={() => setStep(2)}>
              Começar pelos cartões
            </button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className="stack" aria-labelledby="cu-step-2">
          <div className="section-head">
            <h2 id="cu-step-2">2. Faturas de cartão sem pagamento</h2>
            <button type="button" className="btn btn--ghost" onClick={() => setStep(3)}>
              Próximo passo
            </button>
          </div>
          <div className="catchup-guide">
            <strong>Como funciona este passo:</strong>
            <ol>
              <li>
                Primeiro, <strong>importe a fatura</strong> de cada cartão (inclusive PDF, como o
                Mercado Pago) para registrar compras e parcelamentos.
              </li>
              <li>
                Se você vai <strong>importar o extrato da conta no Passo 3</strong>,{' '}
                <strong>não precisa clicar em “Paguei tudo”</strong> — o app casa o pagamento
                automaticamente ao ler o extrato.
              </li>
              <li>
                Clique em <strong>“Paguei tudo”</strong> apenas se <em>não</em> for importar o
                extrato daquela conta ou se a fatura for anterior ao início do app (use a opção para
                não mexer no saldo).
              </li>
            </ol>
          </div>
          {data.unpaidInvoices.length === 0 ? (
            <div className="card empty empty--compact">
              <CreditCard size={28} aria-hidden="true" />
              <p className="muted">Nenhuma fatura fechada sem pagamento.</p>
            </div>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {data.unpaidInvoices.map((inv) => (
                <InvoiceCatchUpItem
                  key={`${inv.cardId}-${inv.referenceMonth}`}
                  inv={inv}
                  accounts={activeAccounts}
                  today={data.today}
                />
              ))}
            </ul>
          )}
        </section>
      )}

      {step === 3 && (
        <section className="stack" aria-labelledby="cu-step-3">
          <div className="section-head">
            <h2 id="cu-step-3">3. Contas (na ordem sugerida)</h2>
            <button type="button" className="btn btn--ghost" onClick={() => setStep(4)}>
              Próximo passo
            </button>
          </div>
          <p className="muted">
            Importe o extrato desde a última data ou informe apenas o saldo real de hoje. Se o banco
            (como a Caixa) só gera PDF por mês ou período curto, envie um arquivo por vez — o app
            não duplica lançamentos já importados.
          </p>
          {data.accounts.length === 0 ? (
            <div className="card empty empty--compact">
              <Landmark size={28} aria-hidden="true" />
              <p className="muted">Nenhuma conta ativa.</p>
            </div>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {data.accounts.map((st) => {
                const acc = accountsById.get(st.id);
                if (!acc) return null;
                return (
                  <AccountBalanceRow
                    key={st.id}
                    account={acc}
                    status={st}
                    today={data.today}
                    showImportLink
                  />
                );
              })}
            </ul>
          )}
        </section>
      )}

      {step === 4 && (
        <section className="stack" aria-labelledby="cu-step-4">
          <div className="section-head">
            <h2 id="cu-step-4">4. Previstos vencidos por mês</h2>
            <button type="button" className="btn btn--ghost" onClick={() => setStep(5)}>
              Próximo passo
            </button>
          </div>
          {batchSettle.isError && (
            <p className="alert alert--error" role="alert">
              {errorText(batchSettle.error)}
            </p>
          )}
          {data.overdueByMonth.length === 0 ? (
            <div className="card empty empty--compact">
              <CheckCircle2 size={28} className="income" aria-hidden="true" />
              <p className="muted">Nenhum lançamento previsto vencido.</p>
            </div>
          ) : (
            data.overdueByMonth.map((group) => (
              <div key={group.month} className="stack">
                <div className="section-head">
                  <h3>
                    {monthLabel(group.month)} ({group.items.length})
                  </h3>
                  <button
                    type="button"
                    className="btn"
                    disabled={batchSettle.isPending}
                    onClick={() =>
                      batchSettle.mutate(
                        group.items.map((i) => i.id),
                        {
                          onSuccess: (r) =>
                            toast({
                              text: `${r.confirmed} lançamentos de ${monthLabel(group.month)} confirmados.`,
                            }),
                        },
                      )
                    }
                  >
                    Confirmar todos de {monthLabel(group.month)}
                  </button>
                </div>
                <p className="muted">
                  {group.totalIncome > 0 && <>Entradas: {money(group.totalIncome, hidden)} · </>}
                  Saídas: {money(group.totalExpense, hidden)}
                </p>
                <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
                  {group.items.map((item) => (
                    <PlannedCatchUpRow key={item.id} item={item} today={data.today} />
                  ))}
                </ul>
              </div>
            ))
          )}
        </section>
      )}

      {step === 5 && (
        <section className="stack" aria-labelledby="cu-step-5">
          <div className="section-head">
            <h2 id="cu-step-5">5. Valores variáveis (estimados)</h2>
            <button type="button" className="btn btn--ghost" onClick={() => setStep(6)}>
              Próximo passo
            </button>
          </div>
          {data.variableEntries.length === 0 ? (
            <div className="card empty empty--compact">
              <SlidersHorizontal size={28} aria-hidden="true" />
              <p className="muted">Nenhum valor estimado aguardando confirmação.</p>
            </div>
          ) : (
            <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
              {data.variableEntries.map((item) => (
                <PlannedCatchUpRow key={item.id} item={item} today={data.today} />
              ))}
            </ul>
          )}
        </section>
      )}

      {step === 6 && (
        <section className="stack" aria-labelledby="cu-step-6">
          <div className="section-head">
            <h2 id="cu-step-6">6. Conferência final de saldo</h2>
            <Link to="/" className="btn btn--ghost">
              Ir para o Início
            </Link>
          </div>
          <p className="muted">
            Confira o saldo de hoje de cada conta com o app do banco. Quando o saldo bate, a conta é
            marcada como atualizada.
          </p>
          <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
            {data.accounts.map((st) => {
              const acc = accountsById.get(st.id);
              if (!acc) return null;
              return (
                <AccountBalanceRow
                  key={st.id}
                  account={acc}
                  status={st}
                  today={data.today}
                  showImportLink={false}
                />
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}
