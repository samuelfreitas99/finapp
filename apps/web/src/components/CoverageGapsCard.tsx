import type { Account, CoverageGapDto } from '@finapp/shared';
import { ArrowRightLeft } from 'lucide-react';
import { useState } from 'react';
import { formatDate, money } from '../lib/format';
import { useHiddenValues } from '../lib/hidden-values';
import { useCreateTransfer } from '../lib/queries';
import { errorText } from '../pages/transactions/EntryForm';
import { useToast } from './Toast';

function GapItem({
  gap,
  accounts,
  today,
}: {
  gap: CoverageGapDto;
  accounts: Account[];
  today: string;
}) {
  const { hidden } = useHiddenValues();
  const toast = useToast();
  const transfer = useCreateTransfer();
  const sources = accounts.filter((a) => !a.archived && a.id !== gap.accountId);
  const defaultSource = gap.suggestedSourceAccountId ?? sources[0]?.id ?? '';
  const [custom, setCustom] = useState(false);
  const [fromAccountId, setFromAccountId] = useState(defaultSource);
  const [status, setStatus] = useState<'settled' | 'planned'>('settled');
  const [date, setDate] = useState(today);

  const runTransfer = (srcId: string, st: 'settled' | 'planned', dt: string) => {
    if (!srcId) return;
    transfer.mutate(
      {
        fromAccountId: srcId,
        toAccountId: gap.accountId,
        amount: gap.shortfall,
        date: dt,
        status: st,
        description: `Cobertura: ${gap.description}`,
      },
      {
        onSuccess: () => {
          toast({
            text:
              st === 'settled'
                ? `${money(gap.shortfall)} transferidos para ${gap.accountName}.`
                : `Transferência de ${money(gap.shortfall)} agendada para ${formatDate(dt)}.`,
          });
          setCustom(false);
        },
      },
    );
  };

  return (
    <li className="stack" style={{ padding: '8px 0' }}>
      <p>
        <strong>
          Faltam <span className="num">{money(gap.shortfall, hidden)}</span> em {gap.accountName}
        </strong>{' '}
        para {gap.description} em {formatDate(gap.date)}.
      </p>
      {transfer.isError && (
        <p className="alert alert--error" role="alert">
          {errorText(transfer.error)}
        </p>
      )}
      {!custom ? (
        <div className="form-actions">
          {defaultSource && (
            <button
              type="button"
              className="btn btn--primary"
              disabled={transfer.isPending}
              onClick={() => runTransfer(defaultSource, 'settled', today)}
            >
              <ArrowRightLeft size={16} aria-hidden="true" />
              {gap.suggestedSourceAccountName
                ? `Transferir de ${gap.suggestedSourceAccountName} hoje`
                : 'Transferir hoje'}
            </button>
          )}
          {sources.length > 0 && (
            <button
              type="button"
              className="btn btn--ghost"
              disabled={transfer.isPending}
              onClick={() => {
                setFromAccountId(defaultSource);
                setDate(gap.date >= today ? gap.date : today);
                setStatus('planned');
                setCustom(true);
              }}
            >
              Agendar / escolher conta
            </button>
          )}
        </div>
      ) : (
        <div className="form card card--pad">
          <div className="field">
            <label htmlFor={`cov-src-${gap.accountId}`}>Transferir de</label>
            <select
              id={`cov-src-${gap.accountId}`}
              className="input"
              value={fromAccountId}
              onChange={(e) => setFromAccountId(e.target.value)}
            >
              {sources.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({money(a.balance, hidden)})
                </option>
              ))}
            </select>
          </div>
          <div className="field-row">
            <div className="field">
              <label htmlFor={`cov-st-${gap.accountId}`}>Situação</label>
              <select
                id={`cov-st-${gap.accountId}`}
                className="input"
                value={status}
                onChange={(e) => setStatus(e.target.value as 'settled' | 'planned')}
              >
                <option value="settled">Efetivada (hoje)</option>
                <option value="planned">Prevista (agendada)</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor={`cov-dt-${gap.accountId}`}>Data</label>
              <input
                id={`cov-dt-${gap.accountId}`}
                type="date"
                className="input"
                value={date}
                max={status === 'settled' ? today : undefined}
                onChange={(e) => e.target.value && setDate(e.target.value)}
              />
            </div>
          </div>
          <div className="form-actions">
            <button
              type="button"
              className="btn btn--primary"
              disabled={transfer.isPending || !fromAccountId}
              onClick={() => runTransfer(fromAccountId, status, date)}
            >
              {transfer.isPending ? 'Salvando…' : 'Confirmar transferência'}
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => setCustom(false)}>
              Cancelar
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

/** Alertas de cobertura de débitos no Início com transferência em um toque (13.3). */
export function CoverageGapsCard({
  gaps,
  accounts,
  today,
}: {
  gaps: CoverageGapDto[];
  accounts: Account[];
  today: string;
}) {
  if (gaps.length === 0) return null;
  return (
    <section className="card card--pad stack" aria-labelledby="coverage-title">
      <h2 id="coverage-title">Cobertura de débitos</h2>
      <ul className="list">
        {gaps.map((g) => (
          <GapItem key={g.accountId} gap={g} accounts={accounts} today={today} />
        ))}
      </ul>
    </section>
  );
}

