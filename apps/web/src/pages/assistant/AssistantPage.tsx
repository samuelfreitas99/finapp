import type { AiStatus, AssistantAskResponse } from '@finapp/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { MessageSquare, Send, Sparkles } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { api, spacePath } from '../../lib/api';
import { useSpaceId } from '../../lib/queries';

interface ChatItem {
  role: 'user' | 'assistant';
  content: string;
  toolsUsed?: string[];
  mode?: AssistantAskResponse['mode'];
}

const SUGGESTIONS = [
  'Quanto gastei com alimentação este mês?',
  'Quanto tenho disponível atualmente?',
  'Quais foram minhas maiores despesas?',
  'Quanto ainda tenho para pagar no cartão?',
  'Estou gastando mais do que no mês passado?',
  'Quanto provavelmente terei no final do mês?',
];

export function AssistantPage() {
  const spaceId = useSpaceId();
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatItem[]>([]);

  const status = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<AiStatus>('/api/ai/status'),
  });

  const ask = useMutation({
    mutationFn: (text: string) =>
      api<AssistantAskResponse>(spacePath(spaceId, '/assistant/ask'), {
        method: 'POST',
        body: {
          message: text,
          history: messages.slice(-10).map((m) => ({ role: m.role, content: m.content })),
        },
      }),
    onSuccess: (res) => {
      setMessages((cur) => [
        ...cur,
        { role: 'assistant', content: res.reply, toolsUsed: res.toolsUsed, mode: res.mode },
      ]);
    },
    onError: () => {
      setMessages((cur) => [
        ...cur,
        {
          role: 'assistant',
          content: 'Não foi possível enviar sua pergunta agora. Tente novamente.',
          mode: 'unavailable',
        },
      ]);
    },
  });

  const send = (text: string) => {
    const clean = text.trim();
    if (!clean || ask.isPending) return;
    setMessages((cur) => [...cur, { role: 'user', content: clean }]);
    setInput('');
    ask.mutate(clean);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  return (
    <div className="stack">
      <PageHeader title="Assistente financeiro" back="/mais" />
      <p className="muted">
        Consulta apenas leitura nos seus dados reais (IA local privada). Valores previstos são
        marcados como estimativa.
      </p>

      {status.data && !status.data.enabled && (
        <p className="alert" role="status">
          A IA local está desativada neste servidor. Os relatórios, saldos e projeções continuam
          funcionando normalmente.
        </p>
      )}
      {status.data && status.data.enabled && !status.data.available && (
        <p className="alert" role="status">
          O modelo local ({status.data.model ?? 'ollama'}) não respondeu ao teste de disponibilidade
          agora.
        </p>
      )}
      {status.data && status.data.enabled && status.data.available && (
        <p className="muted">
          <Sparkles size={14} aria-hidden="true" /> IA local ativa ({status.data.model}) · seus
          dados não saem do servidor.
        </p>
      )}

      {messages.length === 0 && (
        <section className="card card--pad stack">
          <h2>Perguntas rápidas</h2>
          <div className="chips" style={{ flexWrap: 'wrap', gap: 8 }}>
            {SUGGESTIONS.map((s) => (
              <button key={s} type="button" className="chip" onClick={() => send(s)}>
                {s}
              </button>
            ))}
          </div>
        </section>
      )}

      {messages.length > 0 && (
        <section className="card card--pad chat-thread" aria-live="polite">
          {messages.map((m, idx) => (
            <div key={idx} className={`chat-bubble chat-bubble--${m.role}`}>
              <p>{m.content}</p>
              {m.toolsUsed && m.toolsUsed.length > 0 && (
                <div className="chat-tools">
                  {m.toolsUsed.map((tool) => (
                    <span key={tool} className="ai-badge">
                      {tool}
                    </span>
                  ))}
                </div>
              )}
            </div>
          ))}
          {ask.isPending && (
            <p
              className="muted"
              role="status"
              style={{ display: 'flex', gap: 6, alignItems: 'center' }}
            >
              <MessageSquare size={14} aria-hidden="true" /> Consultando seus dados e preparando a
              resposta…
            </p>
          )}
        </section>
      )}

      <form className="card card--pad inline-bar" onSubmit={onSubmit}>
        <input
          className="input"
          placeholder="Pergunte sobre gastos, faturas, projeção…"
          aria-label="Pergunta para o assistente"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn--primary"
          disabled={ask.isPending || !input.trim()}
        >
          <Send size={16} aria-hidden="true" /> Enviar
        </button>
      </form>
    </div>
  );
}
