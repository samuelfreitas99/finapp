import type {
  AiConversation,
  AiConversationDetail,
  AiMemory,
  AiMemoryKind,
  AiStatus,
  AssistantAskResponse,
} from '@finapp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, MessageSquare, Plus, Send, Sparkles, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { api, spacePath } from '../../lib/api';
import { useSpaceId } from '../../lib/queries';
import { FormattedMessage } from './format-message';

interface ChatItem {
  role: 'user' | 'assistant';
  content: string;
  toolsUsed?: string[];
  mode?: AssistantAskResponse['mode'] | string | null;
  createdAt?: string;
}

const SUGGESTIONS = [
  'Quanto tenho disponível atualmente?',
  'Quais foram minhas maiores despesas?',
  'Quanto ainda tenho para pagar no cartão?',
  'Quanto gastei este mês?',
  'Quanto gastei com alimentação este mês?',
  'Quanto provavelmente terei no final do mês?',
];

const MEMORY_KIND_LABEL: Record<AiMemoryKind, string> = {
  preference: 'Preferência',
  habit: 'Hábito',
  rule_note: 'Regra / Estabelecimento',
  profile: 'Perfil',
};

function formatTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function AssistantPage() {
  const spaceId = useSpaceId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<'chat' | 'memory'>('chat');
  const [input, setInput] = useState('');
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [memKind, setMemKind] = useState<AiMemoryKind>('preference');
  const [memContent, setMemContent] = useState('');
  const endRef = useRef<HTMLDivElement>(null);

  const status = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<AiStatus>('/api/ai/status'),
  });

  const conversations = useQuery({
    queryKey: ['ai-conversations', spaceId],
    queryFn: () => api<{ items: AiConversation[] }>(spacePath(spaceId, '/assistant/conversations')),
    enabled: Boolean(spaceId),
  });

  const memories = useQuery({
    queryKey: ['ai-memories', spaceId],
    queryFn: () => api<{ items: AiMemory[] }>(spacePath(spaceId, '/ai/memories')),
    enabled: Boolean(spaceId),
  });

  const ask = useMutation({
    mutationFn: (text: string) =>
      api<AssistantAskResponse>(spacePath(spaceId, '/assistant/ask'), {
        method: 'POST',
        body: {
          message: text,
          ...(activeConvId ? { conversationId: activeConvId } : {}),
          history: messages.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        },
      }),
    onSuccess: (res) => {
      if (res.conversationId) setActiveConvId(res.conversationId);
      setMessages((cur) => [
        ...cur,
        {
          role: 'assistant',
          content: res.reply,
          toolsUsed: res.toolsUsed,
          mode: res.mode,
          createdAt: res.generatedAt,
        },
      ]);
      void queryClient.invalidateQueries({ queryKey: ['ai-conversations', spaceId] });
    },
    onError: () => {
      setMessages((cur) => [
        ...cur,
        {
          role: 'assistant',
          content: 'Não foi possível enviar sua pergunta agora. Tente novamente.',
          mode: 'unavailable',
          createdAt: new Date().toISOString(),
        },
      ]);
    },
  });

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, ask.isPending]);

  const loadConversation = async (id: string) => {
    if (!id) {
      setActiveConvId(null);
      setMessages([]);
      return;
    }
    try {
      const detail = await api<AiConversationDetail>(
        spacePath(spaceId, `/assistant/conversations/${id}`),
      );
      setActiveConvId(detail.id);
      setMessages(
        detail.messages.map((m) => ({
          role: m.role,
          content: m.content,
          toolsUsed: m.toolsUsed,
          mode: m.mode,
          createdAt: m.createdAt,
        })),
      );
    } catch {
      toast({ text: 'Não foi possível abrir essa conversa.' });
    }
  };

  const deleteConv = useMutation({
    mutationFn: (id: string) =>
      api(spacePath(spaceId, `/assistant/conversations/${id}`), { method: 'DELETE' }),
    onSuccess: () => {
      setActiveConvId(null);
      setMessages([]);
      void queryClient.invalidateQueries({ queryKey: ['ai-conversations', spaceId] });
      toast({ text: 'Conversa removida.' });
    },
  });

  const addMemory = useMutation({
    mutationFn: () =>
      api<AiMemory>(spacePath(spaceId, '/ai/memories'), {
        method: 'POST',
        body: { kind: memKind, content: memContent.trim() },
      }),
    onSuccess: () => {
      setMemContent('');
      void queryClient.invalidateQueries({ queryKey: ['ai-memories', spaceId] });
      toast({ text: 'Memória salva no seu perfil.' });
    },
  });

  const deleteMemory = useMutation({
    mutationFn: (id: string) => api(spacePath(spaceId, `/ai/memories/${id}`), { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ai-memories', spaceId] });
      toast({ text: 'Memória removida.' });
    },
  });

  const send = (text: string) => {
    const clean = text.trim();
    if (!clean || ask.isPending) return;
    setMessages((cur) => [
      ...cur,
      { role: 'user', content: clean, createdAt: new Date().toISOString() },
    ]);
    setInput('');
    ask.mutate(clean);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    send(input);
  };

  const isOnline = Boolean(status.data?.enabled && status.data?.available);

  return (
    <div className="stack">
      <PageHeader title="Assistente financeiro" back="/" />

      <div className="segmented" role="tablist" aria-label="Assistente">
        <button
          type="button"
          role="tab"
          aria-pressed={tab === 'chat'}
          onClick={() => setTab('chat')}
        >
          <MessageSquare size={16} aria-hidden="true" /> Conversa
        </button>
        <button
          type="button"
          role="tab"
          aria-pressed={tab === 'memory'}
          onClick={() => setTab('memory')}
        >
          <Brain size={16} aria-hidden="true" /> Memória ({memories.data?.items.length ?? 0})
        </button>
      </div>

      {status.data && !status.data.enabled && (
        <p className="alert" role="status">
          O assistente está desativado neste servidor. Os relatórios, saldos e projeções continuam
          funcionando normalmente.
        </p>
      )}
      {status.data && status.data.enabled && !status.data.available && (
        <p className="alert" role="status">
          O assistente está temporariamente indisponível. Perguntas rápidas de saldo e faturas
          continuam funcionando normalmente.
        </p>
      )}

      {tab === 'chat' ? (
        <section className="card chat-shell" aria-label="Conversa com o assistente">
          <header className="chat-header">
            <span
              className={`chat-status ${isOnline ? 'chat-status--online' : 'chat-status--offline'}`}
            >
              <span className="chat-status__dot" aria-hidden="true" />
              {isOnline ? 'Online' : 'Indisponível'}
            </span>
            <select
              className="input chat-header__select"
              aria-label="Conversas salvas"
              value={activeConvId ?? ''}
              onChange={(e) => void loadConversation(e.target.value)}
            >
              <option value="">Nova conversa</option>
              {(conversations.data?.items ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                setActiveConvId(null);
                setMessages([]);
              }}
            >
              <Plus size={16} aria-hidden="true" /> Nova
            </button>
            {activeConvId && (
              <button
                type="button"
                className="icon-btn"
                aria-label="Excluir conversa"
                disabled={deleteConv.isPending}
                onClick={() => {
                  if (!window.confirm('Excluir esta conversa?')) return;
                  deleteConv.mutate(activeConvId);
                }}
              >
                <Trash2 size={16} aria-hidden="true" />
              </button>
            )}
          </header>

          <div className="chat-thread" aria-live="polite">
            {messages.length === 0 ? (
              <div className="chat-welcome">
                <div className="chat-avatar chat-avatar--lg" aria-hidden="true">
                  <Sparkles size={24} />
                </div>
                <h2>Como posso ajudar nas suas finanças?</h2>
                <p className="muted">
                  Consulto seus saldos, faturas, despesas e previsões com privacidade — seus dados
                  não saem do servidor e nada é alterado sem sua confirmação.
                </p>
                <div className="chips chat-welcome__chips">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} type="button" className="chip" onClick={() => send(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m, idx) => (
                <div key={idx} className={`chat-row chat-row--${m.role}`}>
                  {m.role === 'assistant' && (
                    <span className="chat-avatar" aria-hidden="true">
                      <Sparkles size={15} />
                    </span>
                  )}
                  <div className={`chat-bubble chat-bubble--${m.role}`}>
                    {m.role === 'assistant' ? (
                      <FormattedMessage content={m.content} />
                    ) : (
                      <p className="chat-bubble__text">{m.content}</p>
                    )}
                    {m.toolsUsed && m.toolsUsed.length > 0 && (
                      <div className="chat-tools">
                        {m.toolsUsed.map((tool) => (
                          <span key={tool} className="ai-badge">
                            {tool}
                          </span>
                        ))}
                      </div>
                    )}
                    {m.createdAt && <span className="chat-meta">{formatTime(m.createdAt)}</span>}
                  </div>
                </div>
              ))
            )}

            {ask.isPending && (
              <div className="chat-row chat-row--assistant" role="status" aria-label="Digitando">
                <span className="chat-avatar" aria-hidden="true">
                  <Sparkles size={15} />
                </span>
                <div className="chat-bubble chat-bubble--assistant">
                  <span className="typing-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                </div>
              </div>
            )}
            <div ref={endRef} />
          </div>

          <form className="chat-composer" onSubmit={onSubmit}>
            <input
              className="input"
              placeholder="Pergunte sobre gastos, faturas, saldo ou previsão…"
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
        </section>
      ) : (
        <>
          <section className="card card--pad stack">
            <h2>Ensinar preferência ao assistente</h2>
            <p className="muted">
              A memória é <strong>individual do seu perfil</strong> (ninguém mais vê, mesmo em
              espaços compartilhados) e ajuda nas respostas e na classificação de extratos.
            </p>
            <form
              className="form"
              onSubmit={(e) => {
                e.preventDefault();
                if (memContent.trim().length < 3) return;
                addMemory.mutate();
              }}
            >
              <div className="field-row">
                <div className="field">
                  <label htmlFor="mem-kind">Tipo</label>
                  <select
                    id="mem-kind"
                    className="input"
                    value={memKind}
                    onChange={(e) => setMemKind(e.target.value as AiMemoryKind)}
                  >
                    {(Object.keys(MEMORY_KIND_LABEL) as AiMemoryKind[]).map((k) => (
                      <option key={k} value={k}>
                        {MEMORY_KIND_LABEL[k]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ flex: 2 }}>
                  <label htmlFor="mem-content">O que o assistente deve lembrar</label>
                  <input
                    id="mem-content"
                    className="input"
                    maxLength={300}
                    placeholder="Ex.: Todo dia 9 transfiro do Nubank para a Caixa para o apartamento"
                    value={memContent}
                    onChange={(e) => setMemContent(e.target.value)}
                  />
                </div>
              </div>
              <div className="form-actions">
                <button
                  type="submit"
                  className="btn btn--primary"
                  disabled={addMemory.isPending || memContent.trim().length < 3}
                >
                  Salvar memória
                </button>
              </div>
            </form>
          </section>

          <section className="card card--pad stack">
            <h2>O que o assistente lembra de você</h2>
            {(memories.data?.items ?? []).length === 0 ? (
              <p className="muted">
                Nenhuma memória salva ainda. Conforme você confirmar regras ou naturezas especiais
                na importação, o assistente aprende automaticamente aqui.
              </p>
            ) : (
              <ul className="list">
                {(memories.data?.items ?? []).map((m) => (
                  <li key={m.id} className="pattern-row">
                    <div className="pattern-row__main">
                      <span>{m.content}</span>
                      <div className="chat-tools">
                        <span className="ai-badge">{MEMORY_KIND_LABEL[m.kind]}</span>
                        <span className="muted">
                          {m.source === 'learned' ? 'Aprendido' : 'Você ensinou'}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="icon-btn"
                      aria-label="Remover memória"
                      onClick={() => deleteMemory.mutate(m.id)}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
