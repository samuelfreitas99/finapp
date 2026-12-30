import { BRAZILIAN_BANKS, todayIn } from '@finapp/core';
import { ACCOUNT_TYPES, type Account, type AccountType } from '@finapp/shared';
import { Archive, ArchiveRestore, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { MoneyInput } from '../../components/MoneyInput';
import { PageHeader } from '../../components/PageHeader';
import { SelectMenu } from '../../components/SelectMenu';
import { useToast } from '../../components/Toast';
import { ACCOUNT_COLORS, ACCOUNT_TYPE_META } from '../../lib/accounts';
import { ApiError } from '../../lib/api';
import { formatDate, money } from '../../lib/format';
import {
  useAccount,
  useAccounts,
  useAdjustBalance,
  useCategories,
  useCreateAccount,
  useCreateTransaction,
  useDeleteAccount,
  useUpdateAccount,
} from '../../lib/queries';

interface FormState {
  name: string;
  type: AccountType;
  initialBalance: number;
  initialDate: string;
  color: string;
  includeInTotals: boolean;
  bankCode: string;
  accountHint: string;
  parentAccountId: string;
  passThrough: boolean;
  isReserve: boolean;
}

function errorText(err: unknown) {
  return err instanceof ApiError ? err.message : 'Algo deu errado. Tente de novo.';
}

type AccountRole = 'daily' | 'reserve' | 'pass_through' | 'excluded';

const ACCOUNT_ROLES: { value: AccountRole; title: string; desc: string }[] = [
  {
    value: 'daily',
    title: 'Dia a dia (Disponível)',
    desc: 'Entra em Disponível no Início e no Planejamento.',
  },
  {
    value: 'reserve',
    title: 'Reserva / guardado',
    desc: 'Entra em Guardado no Início, separado do Disponível (emergência, rendimento, poupança ou conta corrente de reserva).',
  },
  {
    value: 'pass_through',
    title: 'Conta de passagem',
    desc: 'Entra em Disponível e destaca avisos quando faltar saldo para débito automático ou fatura.',
  },
  {
    value: 'excluded',
    title: 'Só acompanhar (fora do resumo)',
    desc: 'Não entra no Disponível/Guardado do Início nem no Planejamento; aparece em Contas e no Patrimônio.',
  },
];

function roleFromFlags(
  flags: Pick<FormState, 'includeInTotals' | 'isReserve' | 'passThrough'>,
): AccountRole {
  if (!flags.includeInTotals) return 'excluded';
  if (flags.isReserve) return 'reserve';
  if (flags.passThrough) return 'pass_through';
  return 'daily';
}

function flagsFromRole(
  role: AccountRole,
): Pick<FormState, 'includeInTotals' | 'isReserve' | 'passThrough'> {
  switch (role) {
    case 'reserve':
      return { includeInTotals: true, isReserve: true, passThrough: false };
    case 'pass_through':
      return { includeInTotals: true, isReserve: false, passThrough: true };
    case 'excluded':
      return { includeInTotals: false, isReserve: false, passThrough: false };
    default:
      return { includeInTotals: true, isReserve: false, passThrough: false };
  }
}

function AccountForm({
  initial,
  parentOptions,
  canBePocket = true,
  submitLabel,
  pending,
  error,
  onSubmit,
}: {
  initial: FormState;
  parentOptions: Account[];
  canBePocket?: boolean;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (state: FormState) => void;
}) {
  const [form, setForm] = useState(initial);
  const [dateTouched, setDateTouched] = useState(false);
  const [roleTouched, setRoleTouched] = useState(false);
  const currentRole = roleFromFlags(form);
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) =>
    setForm((f) => ({ ...f, [key]: value }));
  const chosenParent = form.parentAccountId
    ? parentOptions.find((a) => a.id === form.parentAccountId)
    : undefined;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({ ...form, name: form.name.trim() });
  };

  return (
    <form className="form card card--pad" onSubmit={submit} noValidate>
      {Boolean(error) && (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      )}
      <div className="field">
        <label htmlFor="name">Nome</label>
        <input
          id="name"
          className="input"
          placeholder="Ex.: Nubank, Carteira, VR"
          required
          maxLength={120}
          value={form.name}
          onChange={(e) => set('name', e.target.value)}
        />
      </div>

      <fieldset className="field fieldset">
        <legend className="field-label">Tipo</legend>
        <div className="choice-grid">
          {ACCOUNT_TYPES.map((t) => {
            const meta = ACCOUNT_TYPE_META[t];
            const Icon = meta.icon;
            return (
              <button
                key={t}
                type="button"
                className="choice"
                aria-pressed={form.type === t}
                onClick={() =>
                  setForm((f) => ({
                    ...f,
                    type: t,
                    ...(!roleTouched && !f.parentAccountId
                      ? flagsFromRole(t === 'savings' || t === 'investment' ? 'reserve' : 'daily')
                      : {}),
                  }))
                }
              >
                <Icon size={20} aria-hidden="true" />
                {meta.label}
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="field">
        <label htmlFor="initialBalance">Saldo em {formatDate(form.initialDate)}</label>
        <MoneyInput
          id="initialBalance"
          value={form.initialBalance}
          onChange={(v) => set('initialBalance', v)}
          allowNegative
          aria-describedby="initialBalance-hint"
        />
        <span id="initialBalance-hint" className="muted field-hint">
          O saldo que a conta tinha nessa data. Lançamentos antes dela não entram.
        </span>
      </div>

      <div className="field">
        <label htmlFor="initialDate">Data do saldo</label>
        <input
          id="initialDate"
          className="input"
          type="date"
          required
          value={form.initialDate}
          onChange={(e) => {
            if (!e.target.value) return;
            setDateTouched(true);
            set('initialDate', e.target.value);
          }}
        />
      </div>

      <fieldset className="field fieldset">
        <legend className="field-label">Cor</legend>
        <div className="swatches">
          {ACCOUNT_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className="swatch"
              style={{ background: c }}
              aria-pressed={form.color === c}
              aria-label={`Cor ${c}`}
              onClick={() => set('color', c)}
            />
          ))}
        </div>
      </fieldset>

      {canBePocket && parentOptions.length > 0 && (
        <div className="field">
          <label htmlFor="parentAccountId">Caixinha dentro de (opcional)</label>
          <SelectMenu
            id="parentAccountId"
            ariaLabel="Caixinha dentro de (opcional)"
            value={form.parentAccountId}
            onChange={(nextParentId) => {
              const p = parentOptions.find((a) => a.id === nextParentId);
              setForm((f) => ({
                ...f,
                parentAccountId: nextParentId,
                ...(p ? { includeInTotals: p.includeInTotals, isReserve: true } : {}),
                ...(p && !dateTouched ? { initialDate: p.initialDate } : {}),
              }));
            }}
            options={[
              { value: '', label: 'Conta principal (não é caixinha)' },
              ...parentOptions.map((a) => ({
                value: a.id,
                label: a.name,
                subtitle: `Início em ${formatDate(a.initialDate)}`,
              })),
            ]}
          />
          <span className="muted field-hint">
            Use para cofrinhos/caixinhas (ex.: Caixinha do Nubank). O saldo aparece junto da conta
            principal, separado entre disponível e guardado.
          </span>
        </div>
      )}

      {chosenParent ? (
        <p className="muted">
          <strong>Papel desta caixinha:</strong> herda &ldquo;somar no resumo&rdquo; de{' '}
          {chosenParent.name} ({chosenParent.includeInTotals ? 'sim' : 'não'}) e entra
          automaticamente em <strong>Guardado</strong> no Início.
        </p>
      ) : (
        <fieldset className="field fieldset">
          <legend className="field-label">Como esta conta entra no app</legend>
          <div className="role-list" role="radiogroup" aria-label="Papel da conta">
            {ACCOUNT_ROLES.map((role) => {
              const selected = currentRole === role.value;
              return (
                <button
                  key={role.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={selected ? 'role-option role-option--selected' : 'role-option'}
                  onClick={() => {
                    setRoleTouched(true);
                    setForm((f) => ({ ...f, ...flagsFromRole(role.value) }));
                  }}
                >
                  <strong>{role.title}</strong>
                  <span className="muted">{role.desc}</span>
                </button>
              );
            })}
          </div>
        </fieldset>
      )}

      <details className="entry__more">
        <summary>Para reconhecer extratos (opcional)</summary>
        <div className="stack">
          <div className="field">
            <label htmlFor="bankCode">Banco</label>
            <SelectMenu
              id="bankCode"
              ariaLabel="Banco"
              value={form.bankCode}
              onChange={(val) => set('bankCode', val)}
              searchable
              searchPlaceholder="Buscar banco ou código…"
              options={[
                { value: '', label: 'Não informar' },
                ...BRAZILIAN_BANKS.map((b) => ({
                  value: b.code,
                  label: b.name,
                  badge: b.code,
                })),
              ]}
            />
            <span className="muted field-hint">
              Ajuda a identificar transferências entre suas próprias contas ao importar extratos.
            </span>
          </div>
          <div className="field">
            <label htmlFor="accountHint">Número ou final da conta</label>
            <input
              id="accountHint"
              className="input"
              placeholder="Ex.: 59258209-2 ou últimos 4 dígitos"
              maxLength={40}
              value={form.accountHint}
              onChange={(e) => set('accountHint', e.target.value)}
            />
          </div>
        </div>
      </details>

      <button
        className="btn btn--primary btn--block"
        type="submit"
        disabled={pending || !form.name.trim()}
      >
        {pending ? 'Salvando…' : submitLabel}
      </button>
    </form>
  );
}

export function NewAccountPage() {
  const [searchParams] = useSearchParams();
  const parentFromUrl = searchParams.get('mae') ?? '';
  const create = useCreateAccount();
  const existing = useAccounts({ includeArchived: true });
  const parentOptions = (existing.data ?? []).filter(
    (a) => !a.archived && a.parentAccountId === null,
  );
  const initialParent = parentOptions.find((a) => a.id === parentFromUrl);
  const color =
    initialParent?.color ??
    ACCOUNT_COLORS[(existing.data?.length ?? 0) % ACCOUNT_COLORS.length] ??
    ACCOUNT_COLORS[0];
  const navigate = useNavigate();
  const toast = useToast();
  return (
    <>
      <PageHeader
        title={initialParent ? `Nova caixinha em ${initialParent.name}` : 'Nova conta'}
        back="/contas"
      />
      <AccountForm
        key={`${color}-${initialParent?.id ?? ''}`}
        parentOptions={parentOptions}
        initial={{
          name: '',
          type: initialParent ? 'savings' : 'checking',
          initialBalance: 0,
          initialDate: initialParent?.initialDate ?? todayIn(),
          color,
          includeInTotals: initialParent ? initialParent.includeInTotals : true,
          bankCode: '',
          accountHint: '',
          parentAccountId: initialParent?.id ?? '',
          passThrough: false,
          isReserve: Boolean(initialParent),
        }}
        submitLabel={initialParent ? 'Criar caixinha' : 'Criar conta'}
        pending={create.isPending}
        error={create.error}
        onSubmit={(f) =>
          create.mutate(
            {
              ...f,
              bankCode: f.bankCode || null,
              accountHint: f.accountHint.trim() || null,
              parentAccountId: f.parentAccountId || null,
            },
            {
              onSuccess: (a) => {
                toast({ text: `Conta "${a.name}" criada.` });
                navigate('/contas');
              },
            },
          )
        }
      />
    </>
  );
}

/** Tipos de conta em que o dinheiro costuma render. */
const YIELDING: AccountType[] = ['investment', 'savings', 'checking'];

function AdjustBalance({ account }: { account: Account }) {
  const adjust = useAdjustBalance();
  const createTx = useCreateTransaction();
  const categories = useCategories();
  const toast = useToast();
  const [real, setReal] = useState(account.balance);
  const gain = real - account.balance;
  // Saldo maior que o calculado numa conta que rende: em geral é o rendimento do mês.
  const [asYield, setAsYield] = useState(account.type !== 'checking');
  const yieldCategory = (categories.data ?? []).find(
    (c) => c.kind === 'income' && !c.isSystem && c.name.toLowerCase() === 'rendimentos',
  );
  const canYield = gain > 0 && YIELDING.includes(account.type);
  const useYield = canYield && asYield;
  const error = adjust.error ?? createTx.error;
  const pending = adjust.isPending || createTx.isPending;

  const submit = () => {
    if (useYield) {
      createTx.mutate(
        {
          type: 'income',
          amount: gain,
          date: todayIn(),
          description: 'Rendimento',
          accountId: account.id,
          categoryId: yieldCategory?.id ?? null,
        },
        { onSuccess: () => toast({ text: `Rendimento de ${money(gain)} lançado.` }) },
      );
      return;
    }
    adjust.mutate(
      { accountId: account.id, realBalance: real },
      {
        onSuccess: (r) =>
          toast({
            text: r.adjustment
              ? `Ajuste de ${money(r.adjustment.amount, false, true)} lançado.`
              : 'O saldo já estava certo.',
          }),
      },
    );
  };

  return (
    <section className="card card--pad form" aria-labelledby="adjust-title">
      <div>
        <h2 id="adjust-title">Ajustar saldo</h2>
        <p className="muted">
          Saldo calculado hoje: <span className="num">{money(account.balance)}</span>. Se o banco
          mostra outro valor, informe o real e o FinApp lança a diferença.
        </p>
      </div>
      {Boolean(error) && (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      )}
      <div className="field">
        <label htmlFor="realBalance">Saldo real hoje</label>
        <MoneyInput id="realBalance" value={real} onChange={setReal} allowNegative replaceOnType />
      </div>
      {canYield && (
        <label className="toggle">
          <input type="checkbox" checked={asYield} onChange={(e) => setAsYield(e.target.checked)} />
          <span>
            <strong>Os {money(gain)} a mais são rendimento</strong>
            <span className="muted">
              {' '}
              Entram como receita em Rendimentos (aparecem nos relatórios). Desmarcado, vira só um
              ajuste, fora das receitas.
            </span>
          </span>
        </label>
      )}
      <button
        type="button"
        className="btn"
        disabled={pending || real === account.balance}
        onClick={submit}
      >
        {useYield ? `Lançar rendimento de ${money(gain)}` : `Ajustar para ${money(real)}`}
      </button>
    </section>
  );
}

export function EditAccountPage() {
  const { id = '' } = useParams();
  const account = useAccount(id);
  const allAccounts = useAccounts({ includeArchived: true });
  const update = useUpdateAccount(id);
  const remove = useDeleteAccount(id);
  const navigate = useNavigate();
  const toast = useToast();

  if (account.isPending) return <div className="skeleton" style={{ height: 420 }} />;
  if (account.isError || !account.data) {
    return (
      <>
        <PageHeader title="Conta" back="/contas" />
        <p className="alert alert--error" role="alert">
          {errorText(account.error)}
        </p>
      </>
    );
  }
  const a = account.data;
  const hasPockets = (allAccounts.data ?? []).some((x) => x.parentAccountId === a.id);
  const parentOptions = (allAccounts.data ?? []).filter(
    (x) => !x.archived && x.parentAccountId === null && x.id !== a.id,
  );

  const setArchived = (archived: boolean) =>
    update.mutate(
      { archived },
      {
        onSuccess: () =>
          toast({
            text: archived ? `"${a.name}" arquivada.` : `"${a.name}" de volta às contas.`,
            action: { label: 'Desfazer', run: () => update.mutate({ archived: !archived }) },
          }),
      },
    );

  return (
    <>
      <PageHeader title={a.name} back="/contas" />
      <AccountForm
        key={a.id}
        parentOptions={parentOptions}
        canBePocket={!hasPockets}
        initial={{
          name: a.name,
          type: a.type,
          initialBalance: a.initialBalance,
          initialDate: a.initialDate,
          color: a.color ?? ACCOUNT_COLORS[0],
          includeInTotals: a.includeInTotals,
          bankCode: a.bankCode ?? '',
          accountHint: a.accountHint ?? '',
          parentAccountId: a.parentAccountId ?? '',
          passThrough: a.passThrough,
          isReserve: a.isReserve,
        }}
        submitLabel="Salvar"
        pending={update.isPending}
        error={update.error}
        onSubmit={(f) =>
          update.mutate(
            {
              ...f,
              bankCode: f.bankCode || null,
              accountHint: f.accountHint.trim() || null,
              parentAccountId: f.parentAccountId || null,
            },
            { onSuccess: () => toast({ text: 'Conta salva.' }) },
          )
        }
      />

      {!a.archived && <AdjustBalance key={a.balance} account={a} />}

      <section className="card card--pad form" aria-label="Arquivar ou excluir">
        {remove.isError && (
          <p className="alert" role="alert">
            {errorText(remove.error)}
          </p>
        )}
        <button
          type="button"
          className="btn"
          disabled={update.isPending}
          onClick={() => setArchived(!a.archived)}
        >
          {a.archived ? (
            <ArchiveRestore size={18} aria-hidden="true" />
          ) : (
            <Archive size={18} aria-hidden="true" />
          )}
          {a.archived ? 'Desarquivar conta' : 'Arquivar conta'}
        </button>
        <button
          type="button"
          className="btn btn--danger"
          disabled={remove.isPending}
          onClick={() => {
            if (
              !window.confirm(
                `Excluir a conta "${a.name}"? Só é possível se não tiver lançamentos.`,
              )
            )
              return;
            remove.mutate(undefined, {
              onSuccess: () => {
                toast({ text: `Conta "${a.name}" excluída.` });
                navigate('/contas');
              },
            });
          }}
        >
          <Trash2 size={18} aria-hidden="true" />
          Excluir conta
        </button>
      </section>
    </>
  );
}
