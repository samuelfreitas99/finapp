import type { NotificationSettings, NotificationType } from '@finapp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { PageHeader } from '../components/PageHeader';
import { useToast } from '../components/Toast';
import { useMe, meKey } from '../auth/session';
import { api } from '../lib/api';
import { markUnlocked } from '../lib/app-lock';
import { currentSubscription, disablePush, enablePush, pushSupported } from '../lib/push';
import { errorText } from './transactions/EntryForm';
import { DeleteAccountCard } from './DeleteAccountCard';
import { PasskeysCard } from './PasskeysCard';
import { TwoFactorCard } from './TwoFactorCard';

const TYPE_LABEL: Record<NotificationType, { label: string; days?: boolean }> = {
  due_soon: { label: 'Contas e parcelas a vencer', days: true },
  overdue: { label: 'Vencidos e não pagos' },
  invoice_closing: { label: 'Fatura fecha amanhã' },
  invoice_closed: { label: 'Fatura fechou' },
  invoice_due: { label: 'Fatura a vencer', days: true },
  income_unconfirmed: { label: 'Receita prevista não confirmada' },
  negative_forecast: { label: 'Saldo previsto negativo' },
  budget: { label: 'Orçamento perto do limite' },
  card_limit: { label: 'Limite do cartão acima de 80%' },
  split_pending: { label: 'Racha com saldo pendente' },
  reminder: { label: 'Lembretes no horário' },
  weekly_summary: { label: 'Resumo da semana (toda segunda)' },
  monthly_summary: { label: 'Resumo do mês (todo dia 1)' },
  import_reminder: { label: 'Lembrete para importar extrato', days: true },
  coverage: { label: 'Cobertura de débitos (saldo insuficiente na conta)', days: true },
};

const KEY = ['notification-settings'];

function PushCard() {
  const toast = useToast();
  const [state, setState] = useState<'loading' | 'on' | 'off' | 'unsupported'>(() =>
    pushSupported() ? 'loading' : 'unsupported',
  );
  useEffect(() => {
    if (!pushSupported()) return;
    currentSubscription()
      .then((s) => setState(s && Notification.permission === 'granted' ? 'on' : 'off'))
      .catch(() => setState('off'));
  }, []);
  const toggle = useMutation({
    mutationFn: () => (state === 'on' ? disablePush() : enablePush()),
    onSuccess: () => {
      setState((s) => (s === 'on' ? 'off' : 'on'));
      toast({
        text: state === 'on' ? 'Notificações desligadas neste aparelho.' : 'Notificações ligadas.',
      });
    },
  });
  const test = useMutation({
    mutationFn: () => api<{ sent: number }>('/api/push/test', { method: 'POST', body: {} }),
    onSuccess: (r) =>
      toast({ text: r.sent ? 'Enviamos uma notificação de teste.' : 'Nenhum aparelho inscrito.' }),
  });
  const error = toggle.error ?? test.error;
  return (
    <section className="card card--pad form" aria-labelledby="push-title">
      <h2 id="push-title">Notificações no aparelho</h2>
      {state === 'unsupported' ? (
        <p className="muted">
          Este navegador não recebe notificações. No iPhone, instale o FinApp na tela de início
          (Compartilhar → Adicionar à Tela de Início) e abra por lá.
        </p>
      ) : (
        <p className="muted">
          Avisos de vencimentos, faturas e saldo negativo, mesmo com o app fechado.
          {state === 'on' ? ' Ligadas neste aparelho.' : ''}
        </p>
      )}
      {Boolean(error) && (
        <p className="alert alert--error" role="alert">
          {errorText(error)}
        </p>
      )}
      {state !== 'unsupported' && (
        <div className="form-actions">
          {state === 'on' && (
            <button
              type="button"
              className="btn"
              disabled={test.isPending}
              onClick={() => test.mutate()}
            >
              Enviar teste
            </button>
          )}
          <button
            type="button"
            className={state === 'on' ? 'btn' : 'btn btn--primary'}
            disabled={state === 'loading' || toggle.isPending}
            onClick={() => toggle.mutate()}
          >
            {state === 'on' ? (
              <BellOff size={18} aria-hidden="true" />
            ) : (
              <Bell size={18} aria-hidden="true" />
            )}
            {state === 'on' ? 'Desligar' : 'Ligar notificações'}
          </button>
        </div>
      )}
    </section>
  );
}

function AlertSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const settings = useQuery({
    queryKey: KEY,
    queryFn: () => api<NotificationSettings>('/api/notification-settings'),
  });
  const save = useMutation({
    mutationFn: (body: Partial<NotificationSettings>) =>
      api<NotificationSettings>('/api/notification-settings', { method: 'PATCH', body }),
    onSuccess: (data) => qc.setQueryData(KEY, data),
    onError: (err) => toast({ text: errorText(err) }),
  });
  if (settings.isPending) return <div className="skeleton" style={{ height: 300 }} />;
  if (!settings.data) return null;
  const s = settings.data;
  return (
    <section className="card card--pad form" aria-labelledby="alerts-title">
      <h2 id="alerts-title">Quais avisos receber</h2>
      <ul className="list settings-list">
        {s.types
          .filter((t) => !['split_pending'].includes(t.type))
          .map((t) => {
            const meta = TYPE_LABEL[t.type];
            return (
              <li key={t.type} className="settings-row">
                <label className="toggle">
                  <input
                    type="checkbox"
                    checked={t.enabled}
                    onChange={(e) => save.mutate({ types: [{ ...t, enabled: e.target.checked }] })}
                  />
                  <span>
                    <strong>{meta.label}</strong>
                  </span>
                </label>
                {meta.days && t.enabled && (
                  <label className="settings-days">
                    <span className="muted">
                      {t.type === 'import_reminder' ? 'Lembrar após' : 'Avisar'}
                    </span>
                    <select
                      className="input"
                      value={t.daysBefore}
                      onChange={(e) =>
                        save.mutate({ types: [{ ...t, daysBefore: Number(e.target.value) }] })
                      }
                    >
                      {(t.type === 'import_reminder'
                        ? [7, 10, 15, 20, 30]
                        : t.type === 'coverage'
                          ? [3, 5, 7, 10, 15]
                          : [0, 1, 2, 3, 5, 7]
                      ).map((n) => (
                        <option key={n} value={n}>
                          {t.type === 'import_reminder'
                            ? `${n} dias sem importar`
                            : n === 0
                              ? 'só no dia'
                              : `${n} dia${n > 1 ? 's' : ''} antes`}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </li>
            );
          })}
      </ul>
      <fieldset className="fieldset">
        <legend className="field-label">Horário de silêncio</legend>
        <div className="field-row">
          <div className="field">
            <label htmlFor="quiet-start">De</label>
            <input
              id="quiet-start"
              type="time"
              className="input"
              value={s.quietStart ?? ''}
              onChange={(e) => save.mutate({ quietStart: e.target.value || null })}
            />
          </div>
          <div className="field">
            <label htmlFor="quiet-end">Até</label>
            <input
              id="quiet-end"
              type="time"
              className="input"
              value={s.quietEnd ?? ''}
              onChange={(e) => save.mutate({ quietEnd: e.target.value || null })}
            />
          </div>
        </div>
        <span className="muted field-hint">Nesse horário os avisos esperam e chegam depois.</span>
      </fieldset>
    </section>
  );
}

function PinCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const me = useMe();
  const enabled = me.data?.pinEnabled ?? false;
  const [mode, setMode] = useState<'idle' | 'set' | 'remove'>('idle');
  const [current, setCurrent] = useState('');
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const valid = (v: string) => v.length >= 4;

  const close = () => {
    setMode('idle');
    setCurrent('');
    setPin('');
    setAgain('');
  };
  const save = useMutation({
    mutationFn: () =>
      mode === 'remove'
        ? api('/api/me/pin', { method: 'DELETE', body: { pin: current } })
        : api('/api/me/pin', {
            method: 'PUT',
            body: { pin, ...(enabled ? { currentPin: current } : {}) },
          }),
    onSuccess: async () => {
      const removed = mode === 'remove';
      if (!removed) markUnlocked();
      close();
      await qc.invalidateQueries({ queryKey: meKey });
      toast({ text: removed ? 'Bloqueio por PIN desligado.' : 'PIN salvo.' });
    },
  });
  const ready =
    mode === 'remove'
      ? valid(current)
      : valid(pin) && pin === again && (!enabled || valid(current));

  return (
    <section className="card card--pad form" aria-labelledby="pin-title">
      <h2 id="pin-title">Bloqueio por PIN</h2>
      <p className="muted">
        {enabled
          ? 'O app pede o PIN ao abrir e depois de 1 minuto em segundo plano.'
          : 'Peça um PIN de 4 a 6 números para abrir o app. Protege seus dados se alguém pegar seu celular desbloqueado.'}
      </p>
      {save.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(save.error)}
        </p>
      )}
      {mode === 'idle' ? (
        <div className="form__actions">
          {enabled && (
            <button type="button" className="btn" onClick={() => setMode('remove')}>
              Desligar
            </button>
          )}
          <button type="button" className="btn btn--primary" onClick={() => setMode('set')}>
            {enabled ? 'Trocar PIN' : 'Criar PIN'}
          </button>
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) save.mutate();
          }}
        >
          {(enabled || mode === 'remove') && (
            <div className="field">
              <label htmlFor="pin-current">PIN atual</label>
              <input
                id="pin-current"
                className="input pin-input"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                value={current}
                onChange={(e) => setCurrent(digits(e.target.value))}
              />
            </div>
          )}
          {mode === 'set' && (
            <>
              <div className="field">
                <label htmlFor="pin-new">Novo PIN (4 a 6 números)</label>
                <input
                  id="pin-new"
                  className="input pin-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={pin}
                  onChange={(e) => setPin(digits(e.target.value))}
                />
              </div>
              <div className="field">
                <label htmlFor="pin-again">Repita o novo PIN</label>
                <input
                  id="pin-again"
                  className="input pin-input"
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  value={again}
                  onChange={(e) => setAgain(digits(e.target.value))}
                />
                {again !== '' && pin !== again && (
                  <p className="muted expense" role="alert">
                    Os PINs não são iguais.
                  </p>
                )}
              </div>
            </>
          )}
          <div className="form__actions">
            <button type="button" className="btn" onClick={close}>
              Cancelar
            </button>
            <button type="submit" className="btn btn--primary" disabled={!ready || save.isPending}>
              {mode === 'remove' ? 'Desligar bloqueio' : 'Salvar PIN'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}

function SelfIdentifiersCard() {
  const { data: me } = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const current = me?.selfIdentifiers ?? { names: [], cpfFragments: [] };
  const [namesText, setNamesText] = useState(
    current.names.length > 0 ? current.names.join('\n') : (me?.user.name ?? ''),
  );
  const [cpfText, setCpfText] = useState(current.cpfFragments.join(', '));
  const save = useMutation({
    mutationFn: () =>
      api('/api/me/self-identifiers', {
        method: 'PUT',
        body: {
          names: namesText
            .split('\n')
            .map((s) => s.trim())
            .filter((s) => s.length >= 2),
          cpfFragments: cpfText
            .split(/[,;\n]+/)
            .map((s) => s.trim())
            .filter((s) => s.length >= 3),
        },
      }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      toast({ text: 'Identificadores salvos.' });
    },
  });

  return (
    <section className="card card--pad stack" aria-labelledby="self-id-title">
      <div>
        <h2 id="self-id-title">Como você aparece nos extratos</h2>
        <p className="muted">
          Usado só para reconhecer transferências entre suas próprias contas ao importar extratos
          (ex.: Pix do Nubank para a Caixa). Fica guardado apenas nas suas configurações privadas.
        </p>
      </div>
      {save.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(save.error)}
        </p>
      )}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <div className="field">
          <label htmlFor="self-names">Seu nome como aparece no banco (um por linha)</label>
          <textarea
            id="self-names"
            className="input"
            rows={2}
            placeholder="Ex.: Samuel Freitas Abreu"
            value={namesText}
            onChange={(e) => setNamesText(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="self-cpf">Trecho do CPF que aparece no Pix (opcional)</label>
          <input
            id="self-cpf"
            className="input"
            placeholder="Ex.: 123.456 (os 6 dígitos do meio)"
            value={cpfText}
            onChange={(e) => setCpfText(e.target.value)}
          />
          <span className="muted field-hint">
            Basta informar os 6 dígitos do meio que os bancos mostram como •••.123.456-••.
          </span>
        </div>
        <div className="form__actions">
          <button type="submit" className="btn btn--primary" disabled={save.isPending}>
            {save.isPending ? 'Salvando…' : 'Salvar'}
          </button>
        </div>
      </form>
    </section>
  );
}

export function SettingsPage() {
  const { data: me } = useMe();
  return (
    <>
      <PageHeader title="Configurações" back="/mais" />
      {me && (
        <SelfIdentifiersCard
          key={`${me.selfIdentifiers.names.join('|')}-${me.selfIdentifiers.cpfFragments.join('|')}`}
        />
      )}
      <PinCard />
      <PasskeysCard />
      <TwoFactorCard />
      <PushCard />
      <AlertSettings />
      <DeleteAccountCard />
    </>
  );
}
