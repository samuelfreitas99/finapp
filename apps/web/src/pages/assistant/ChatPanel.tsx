import {
  AlertTriangle,
  BarChart3,
  Check,
  Copy,
  CreditCard,
  HandCoins,
  Plus,
  Send,
  Sparkles,
  Trash2,
  TrendingUp,
  Wallet,
} from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useToast } from '../../components/Toast';
import { useAssistant } from '../../lib/assistant-context';
import { FormattedMessage } from './format-message';

const QUICK_CARDS = [
  {
    title: 'Saldo',
    question: 'Quanto tenho disponível atualmente?',
    icon: Wallet,
  },
  {
    title: 'Cartões',
    question: 'Quanto ainda tenho para pagar no cartão?',
    icon: CreditCard,
  },
  {
    title: 'Maiores gastos',
    question: 'Quais foram minhas maiores despesas?',
    icon: BarChart3,
  },
  {
    title: 'Comparar mês',
    question: 'Estou gastando mais do que no mês passado?',
    icon: AlertTriangle,
  },
  {
    title: 'Previsão',
    question: 'Quanto provavelmente terei no final do mês?',
    icon: TrendingUp,
  },
  {
    title: 'Dívidas',
    question: 'Quais são minhas dívidas?',
    icon: HandCoins,
  },
] as const;

function formatTime(iso?: string) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function ChatPanel({
  compact = false,
  hideConversationControls = false,
}: {
  compact?: boolean;
  hideConversationControls?: boolean;
}) {
  const {
    isOnline,
    conversations,
    activeConvId,
    messages,
    isPending,
    statusLabel,
    streamingText,
    elapsedSeconds,
    send,
    loadConversation,
    newConversation,
    deleteConversation,
    deletingConv,
  } = useAssistant();
  const toast = useToast();
  const [input, setInput] = useState('');
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, streamingText, isPending]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [input]);

  const handleSend = () => {
    const clean = input.trim();
    if (!clean || isPending) return;
    setInput('');
    send(clean);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    handleSend();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const copyMessage = async (text: string, idx: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIdx(idx);
      window.setTimeout(() => setCopiedIdx((cur) => (cur === idx ? null : cur)), 1800);
    } catch {
      toast({ text: 'Não foi possível copiar a mensagem.' });
    }
  };

  return (
    <div className={compact ? 'chat-shell chat-shell--compact' : 'card chat-shell'}>
      {!hideConversationControls && (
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
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn--ghost chat-header__btn"
            onClick={newConversation}
          >
            <Plus size={16} aria-hidden="true" />
            <span>Nova</span>
          </button>
          {activeConvId && (
            <button
              type="button"
              className="icon-btn"
              aria-label="Excluir conversa"
              disabled={deletingConv}
              onClick={() => {
                if (!window.confirm('Excluir esta conversa?')) return;
                deleteConversation(activeConvId);
              }}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          )}
        </header>
      )}

      <div className="chat-thread" aria-live="polite">
        {messages.length === 0 && !isPending ? (
          <div className="chat-welcome">
            <div className="chat-avatar chat-avatar--lg" aria-hidden="true">
              <Sparkles size={compact ? 20 : 24} />
            </div>
            <h2>Como posso ajudar hoje?</h2>
            <p className="muted">
              Consulto seus saldos, faturas, despesas e previsões com privacidade. Nada é alterado
              sem sua confirmação.
            </p>
            <div
              className={
                compact
                  ? 'chat-suggestions-grid chat-suggestions-grid--compact'
                  : 'chat-suggestions-grid'
              }
            >
              {QUICK_CARDS.map((card) => {
                const Icon = card.icon;
                return (
                  <button
                    key={card.title}
                    type="button"
                    className="chat-suggestion-card"
                    onClick={() => send(card.question)}
                  >
                    <Icon size={16} aria-hidden="true" />
                    <strong>{card.title}</strong>
                    <span>{card.question}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          messages.map((m, idx) => (
            <div key={idx} className={`chat-row chat-row--${m.role}`}>
              {m.role === 'assistant' && (
                <span className="chat-avatar" aria-hidden="true">
                  <Sparkles size={14} />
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
                <div className="chat-meta">
                  {m.role === 'assistant' && (
                    <button
                      type="button"
                      className="chat-copy-btn"
                      aria-label="Copiar resposta"
                      onClick={() => void copyMessage(m.content, idx)}
                    >
                      {copiedIdx === idx ? (
                        <Check size={13} aria-hidden="true" />
                      ) : (
                        <Copy size={13} aria-hidden="true" />
                      )}
                    </button>
                  )}
                  {m.createdAt && <span>{formatTime(m.createdAt)}</span>}
                </div>
              </div>
            </div>
          ))
        )}

        {isPending && (
          <div className="chat-row chat-row--assistant" role="status" aria-live="polite">
            <span className="chat-avatar chat-avatar--pulse" aria-hidden="true">
              <Sparkles size={14} />
            </span>
            <div className="chat-bubble chat-bubble--assistant">
              {streamingText ? (
                <FormattedMessage content={streamingText} />
              ) : (
                <div className="chat-pending">
                  <span className="typing-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span className="chat-pending__label">
                    {statusLabel}
                    {elapsedSeconds > 0 ? ` (${elapsedSeconds}s)` : ''}
                  </span>
                </div>
              )}
              <span className="chat-pending__hint">
                Você pode navegar pelo app — aviso quando terminar.
              </span>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>

      <form className="chat-composer" onSubmit={onSubmit}>
        <textarea
          ref={textareaRef}
          rows={1}
          className="input chat-composer__input"
          placeholder="Pergunte sobre gastos, faturas, saldo…"
          aria-label="Pergunta para o assistente"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button
          type="submit"
          className="btn btn--primary chat-composer__send"
          aria-label="Enviar pergunta"
          disabled={isPending || !input.trim()}
        >
          <Send size={17} aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
