import type { AiMemory, AiMemoryKind } from '@finapp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, MessageSquare, Pause, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '../../components/PageHeader';
import { useToast } from '../../components/Toast';
import { api, spacePath } from '../../lib/api';
import { useAssistant } from '../../lib/assistant-context';
import { ChatPanel, formatConversationDate } from './ChatPanel';

const MEMORY_KIND_LABEL: Record<AiMemoryKind, string> = {
  preference: 'Preferência',
  habit: 'Hábito',
  rule_note: 'Regra / Estabelecimento',
  profile: 'Perfil',
};

export function AssistantPage() {
  const {
    spaceId,
    statusData,
    isOnline,
    conversations,
    activeConvId,
    loadConversation,
    newConversation,
    deleteConversation,
    clearHistory,
    deletingConv,
    clearingHistory,
  } = useAssistant();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<'chat' | 'memory'>('chat');
  const [memKind, setMemKind] = useState<AiMemoryKind>('preference');
  const [memContent, setMemContent] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editKind, setEditKind] = useState<AiMemoryKind>('preference');
  const [editContent, setEditContent] = useState('');

  const memories = useQuery({
    queryKey: ['ai-memories', spaceId],
    queryFn: () => api<{ items: AiMemory[] }>(spacePath(spaceId, '/ai/memories')),
    enabled: Boolean(spaceId),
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

  const updateMemory = useMutation({
    mutationFn: (payload: {
      id: string;
      kind?: AiMemoryKind;
      content?: string;
      active?: boolean;
    }) =>
      api<AiMemory>(spacePath(spaceId, `/ai/memories/${payload.id}`), {
        method: 'PATCH',
        body: {
          ...(payload.kind !== undefined ? { kind: payload.kind } : {}),
          ...(payload.content !== undefined ? { content: payload.content } : {}),
          ...(payload.active !== undefined ? { active: payload.active } : {}),
        },
      }),
    onSuccess: () => {
      setEditingId(null);
      void queryClient.invalidateQueries({ queryKey: ['ai-memories', spaceId] });
      toast({ text: 'Memória atualizada.' });
    },
  });

  const deleteMemory = useMutation({
    mutationFn: (id: string) => api(spacePath(spaceId, `/ai/memories/${id}`), { method: 'DELETE' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['ai-memories', spaceId] });
      toast({ text: 'Memória removida.' });
    },
  });

  return (
    <div className="stack">
      <PageHeader title="Assistente financeiro" back="/" />

      <div className="segmented" role="tablist" aria-label="Assistente">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'chat'}
          aria-pressed={tab === 'chat'}
          onClick={() => setTab('chat')}
        >
          <MessageSquare size={16} aria-hidden="true" /> Conversa
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'memory'}
          aria-pressed={tab === 'memory'}
          onClick={() => setTab('memory')}
        >
          <Brain size={16} aria-hidden="true" /> Memória ({memories.data?.items.length ?? 0})
        </button>
      </div>

      {statusData && !statusData.enabled && (
        <p className="alert" role="status">
          O assistente está desativado neste servidor. Os relatórios, saldos e projeções continuam
          funcionando normalmente.
        </p>
      )}
      {statusData && statusData.enabled && !statusData.available && (
        <p className="alert" role="status">
          O assistente está temporariamente indisponível. Perguntas rápidas de saldo e faturas
          continuam funcionando normalmente.
        </p>
      )}

      {tab === 'chat' ? (
        <div className="chat-layout">
          <aside className="card chat-sidebar" aria-label="Histórico de conversas">
            <div className="chat-sidebar__head">
              <span
                className={`chat-status ${isOnline ? 'chat-status--online' : 'chat-status--offline'}`}
              >
                <span className="chat-status__dot" aria-hidden="true" />
                {isOnline ? 'Online' : 'Indisponível'}
              </span>
              <button
                type="button"
                className="btn btn--ghost chat-header__btn"
                onClick={newConversation}
              >
                <Plus size={16} aria-hidden="true" />
                <span>Nova</span>
              </button>
            </div>
            <ul className="chat-sidebar__list">
              {conversations.length === 0 ? (
                <li className="muted chat-sidebar__empty">Suas conversas aparecerão aqui.</li>
              ) : (
                conversations.map((c) => (
                  <li key={c.id} className="chat-sidebar__item">
                    <button
                      type="button"
                      className={
                        c.id === activeConvId
                          ? 'chat-sidebar__btn chat-sidebar__btn--active'
                          : 'chat-sidebar__btn'
                      }
                      onClick={() => void loadConversation(c.id)}
                    >
                      <span className="chat-conv-title">{c.title}</span>
                      <span className="chat-conv-date">{formatConversationDate(c.updatedAt)}</span>
                    </button>
                    {c.id === activeConvId && (
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label="Excluir conversa"
                        disabled={deletingConv}
                        onClick={() => {
                          if (!window.confirm('Excluir esta conversa?')) return;
                          deleteConversation(c.id);
                        }}
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    )}
                  </li>
                ))
              )}
            </ul>
            {conversations.length > 1 && (
              <div className="chat-history-footer">
                <button
                  type="button"
                  className="btn btn--ghost chat-clear-btn"
                  disabled={clearingHistory}
                  onClick={() => {
                    if (
                      !window.confirm(
                        'Limpar todas as conversas antigas (mantendo apenas a atual)?',
                      )
                    ) {
                      return;
                    }
                    clearHistory();
                  }}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{clearingHistory ? 'Limpando…' : 'Limpar antigas'}</span>
                </button>
              </div>
            )}
          </aside>
          <ChatPanel />
        </div>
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
                    {editingId === m.id ? (
                      <form
                        className="form"
                        style={{ flex: 1 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (editContent.trim().length < 3) return;
                          updateMemory.mutate({
                            id: m.id,
                            kind: editKind,
                            content: editContent.trim(),
                          });
                        }}
                      >
                        <div className="field-row">
                          <div className="field">
                            <label htmlFor={`edit-kind-${m.id}`}>Tipo</label>
                            <select
                              id={`edit-kind-${m.id}`}
                              className="input"
                              value={editKind}
                              onChange={(e) => setEditKind(e.target.value as AiMemoryKind)}
                            >
                              {(Object.keys(MEMORY_KIND_LABEL) as AiMemoryKind[]).map((k) => (
                                <option key={k} value={k}>
                                  {MEMORY_KIND_LABEL[k]}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="field" style={{ flex: 2 }}>
                            <label htmlFor={`edit-content-${m.id}`}>Texto</label>
                            <input
                              id={`edit-content-${m.id}`}
                              className="input"
                              maxLength={300}
                              value={editContent}
                              onChange={(e) => setEditContent(e.target.value)}
                            />
                          </div>
                        </div>
                        <div className="form-actions">
                          <button
                            type="submit"
                            className="btn btn--primary"
                            disabled={updateMemory.isPending || editContent.trim().length < 3}
                          >
                            Salvar
                          </button>
                          <button
                            type="button"
                            className="btn btn--ghost"
                            onClick={() => setEditingId(null)}
                          >
                            Cancelar
                          </button>
                        </div>
                      </form>
                    ) : (
                      <>
                        <div className="pattern-row__main">
                          <span className={!m.active ? 'muted' : undefined}>{m.content}</span>
                          <div className="chat-tools">
                            <span className="ai-badge">{MEMORY_KIND_LABEL[m.kind]}</span>
                            {!m.active && <span className="muted">Pausada</span>}
                            <span className="muted">
                              {m.source === 'learned' ? 'Aprendido' : 'Você ensinou'}
                            </span>
                          </div>
                        </div>
                        <div className="inline-bar">
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label={m.active ? 'Pausar memória' : 'Ativar memória'}
                            title={m.active ? 'Pausar memória' : 'Ativar memória'}
                            disabled={updateMemory.isPending}
                            onClick={() => updateMemory.mutate({ id: m.id, active: !m.active })}
                          >
                            {m.active ? (
                              <Pause size={16} aria-hidden="true" />
                            ) : (
                              <Play size={16} aria-hidden="true" />
                            )}
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label="Editar memória"
                            title="Editar memória"
                            onClick={() => {
                              setEditingId(m.id);
                              setEditKind(m.kind);
                              setEditContent(m.content);
                            }}
                          >
                            <Pencil size={16} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            className="icon-btn"
                            aria-label="Remover memória"
                            title="Remover memória"
                            onClick={() => deleteMemory.mutate(m.id)}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </div>
                      </>
                    )}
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
