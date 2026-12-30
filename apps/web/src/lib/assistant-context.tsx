import type {
  AiConversation,
  AiConversationDetail,
  AiStatus,
  AssistantAskResponse,
  AssistantProposedAction,
} from '@finapp/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router';
import { useToast } from '../components/Toast';
import { api, spacePath } from './api';
import { useSpaceId } from './queries';

export interface ChatItem {
  role: 'user' | 'assistant';
  content: string;
  toolsUsed?: string[];
  mode?: AssistantAskResponse['mode'] | string | null;
  createdAt?: string;
  proposedAction?: AssistantProposedAction | null;
  actionStatus?: 'pending' | 'saved' | 'cancelled';
}

interface AssistantContextValue {
  spaceId: string;
  isOnline: boolean;
  statusData: AiStatus | undefined;
  conversations: AiConversation[];
  activeConvId: string | null;
  messages: ChatItem[];
  isPending: boolean;
  statusLabel: string;
  streamingText: string;
  elapsedSeconds: number;
  unreadCount: number;
  widgetOpen: boolean;
  setWidgetOpen: (open: boolean) => void;
  clearUnread: () => void;
  send: (text: string) => void;
  loadConversation: (id: string) => Promise<void>;
  newConversation: () => void;
  deleteConversation: (id: string) => void;
  clearHistory: () => void;
  updateActionStatus: (idx: number, status: 'saved' | 'cancelled') => void;
  deletingConv: boolean;
  clearingHistory: boolean;
}

const AssistantContext = createContext<AssistantContextValue | null>(null);

interface StreamEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSseChunk(rawBlock: string): StreamEvent | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of rawBlock.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
  }
  if (dataLines.length === 0) return null;
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) as Record<string, unknown> };
  } catch {
    return null;
  }
}

/**
 * Estado global do assistente financeiro acima da troca de rotas:
 * permite navegar pelo app enquanto a IA responde (streaming SSE),
 * mostra contador de resposta pronta e mantém a conversa ativa.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const spaceId = useSpaceId();
  const queryClient = useQueryClient();
  const toast = useToast();
  const location = useLocation();

  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [isPending, setIsPending] = useState(false);
  const [statusLabel, setStatusLabel] = useState('Enviando…');
  const [streamingText, setStreamingText] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);
  const [widgetOpen, setWidgetOpenRaw] = useState(false);

  const locationRef = useRef(location.pathname);
  const widgetOpenRef = useRef(widgetOpen);
  const prevSpaceRef = useRef(spaceId);
  const activeConvRef = useRef(activeConvId);
  const messagesRef = useRef(messages);
  const startedNewRef = useRef(false);
  const autoLoadedRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const abortInflight = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => () => abortInflight(), [abortInflight]);

  const setWidgetOpen = useCallback((open: boolean) => {
    setWidgetOpenRaw(open);
    if (open) setUnreadCount(0);
  }, []);

  useEffect(() => {
    locationRef.current = location.pathname;
  }, [location.pathname]);

  useEffect(() => {
    widgetOpenRef.current = widgetOpen;
  }, [widgetOpen]);

  useEffect(() => {
    activeConvRef.current = activeConvId;
  }, [activeConvId]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  // Limpa o estado ao trocar de espaço.
  useEffect(() => {
    if (prevSpaceRef.current !== spaceId) {
      abortInflight();
      prevSpaceRef.current = spaceId;
      startedNewRef.current = false;
      autoLoadedRef.current = null;
      setActiveConvId(null);
      setMessages([]);
      setStreamingText('');
      setIsPending(false);
      setUnreadCount(0);
    }
  }, [spaceId, abortInflight]);

  // Cronômetro ao vivo enquanto aguarda resposta.
  useEffect(() => {
    if (!isPending) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsedSeconds(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isPending]);

  const status = useQuery({
    queryKey: ['ai-status'],
    queryFn: () => api<AiStatus>('/api/ai/status'),
    staleTime: 60_000,
  });

  const conversations = useQuery({
    queryKey: ['ai-conversations', spaceId],
    queryFn: () => api<{ items: AiConversation[] }>(spacePath(spaceId, '/assistant/conversations')),
    enabled: Boolean(spaceId),
  });

  const deleteConvMutation = useMutation({
    mutationFn: (id: string) =>
      api(spacePath(spaceId, `/assistant/conversations/${id}`), { method: 'DELETE' }),
    onSuccess: (_data, deletedId) => {
      if (activeConvRef.current === deletedId) {
        setActiveConvId(null);
        setMessages([]);
      }
      void queryClient.invalidateQueries({ queryKey: ['ai-conversations', spaceId] });
      toast({ text: 'Conversa removida.' });
    },
  });

  const clearHistoryMutation = useMutation({
    mutationFn: () => {
      const keepId = activeConvRef.current;
      const qs = keepId ? `?keepId=${encodeURIComponent(keepId)}` : '';
      return api<{ deleted: number }>(spacePath(spaceId, `/assistant/conversations${qs}`), {
        method: 'DELETE',
      });
    },
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['ai-conversations', spaceId] });
      toast({
        text:
          res.deleted > 0
            ? `${res.deleted} ${res.deleted === 1 ? 'conversa antiga removida' : 'conversas antigas removidas'}.`
            : 'Nenhuma conversa antiga para limpar.',
      });
    },
  });

  const clearUnread = useCallback(() => setUnreadCount(0), []);

  const newConversation = useCallback(() => {
    abortInflight();
    startedNewRef.current = true;
    setActiveConvId(null);
    setMessages([]);
    setStreamingText('');
    setIsPending(false);
  }, [abortInflight]);

  const updateActionStatus = useCallback((idx: number, next: 'saved' | 'cancelled') => {
    setMessages((cur) => cur.map((m, i) => (i === idx ? { ...m, actionStatus: next } : m)));
  }, []);

  const loadConversation = useCallback(
    async (id: string) => {
      if (!id) {
        newConversation();
        return;
      }
      abortInflight();
      startedNewRef.current = false;
      setIsPending(false);
      setStreamingText('');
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
            ...(m.proposedAction
              ? { proposedAction: m.proposedAction, actionStatus: 'pending' as const }
              : {}),
          })),
        );
      } catch {
        toast({ text: 'Não foi possível abrir essa conversa.' });
      }
    },
    [spaceId, newConversation, abortInflight, toast],
  );

  // Continuidade estilo WhatsApp: retoma automaticamente a conversa mais recente.
  useEffect(() => {
    const first = conversations.data?.items[0];
    if (
      !spaceId ||
      !first ||
      autoLoadedRef.current === spaceId ||
      startedNewRef.current ||
      activeConvId !== null ||
      messages.length > 0
    ) {
      return;
    }
    autoLoadedRef.current = spaceId;
    void loadConversation(first.id);
  }, [spaceId, conversations.data?.items, activeConvId, messages.length, loadConversation]);

  const notifyIfBackground = useCallback(() => {
    const viewingChat = locationRef.current === '/assistente' || widgetOpenRef.current;
    if (!viewingChat) {
      setUnreadCount((c) => c + 1);
      toast({ text: 'Resposta do assistente pronta!' });
    }
  }, [toast]);

  const send = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean || !spaceId || isPending) return;
      const targetSpace = spaceId;
      const convId = activeConvRef.current;
      const historyPayload = messagesRef.current
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((cur) => [
        ...cur,
        { role: 'user', content: clean, createdAt: new Date().toISOString() },
      ]);
      setIsPending(true);
      setStreamingText('');
      setStatusLabel('Consultando seus dados…');

      const run = async () => {
        const controller = new AbortController();
        abortRef.current = controller;
        let receivedAnyEvent = false;
        let finalReceived = false;
        let accumulated = '';
        try {
          const res = await fetch(spacePath(targetSpace, '/assistant/ask-stream'), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'include',
            signal: controller.signal,
            body: JSON.stringify({
              message: clean,
              ...(convId ? { conversationId: convId } : {}),
              history: historyPayload,
            }),
          });

          if (!res.ok || !res.body) {
            throw new Error(`HTTP ${res.status}`);
          }

          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const blocks = buffer.split('\n\n');
            buffer = blocks.pop() ?? '';
            for (const block of blocks) {
              const evt = parseSseChunk(block);
              if (!evt) continue;
              receivedAnyEvent = true;
              if (evt.event === 'status' && typeof evt.data.label === 'string') {
                setStatusLabel(evt.data.label);
              } else if (evt.event === 'delta' && typeof evt.data.text === 'string') {
                accumulated += evt.data.text;
                if (prevSpaceRef.current === targetSpace) {
                  setStreamingText(accumulated);
                }
              } else if (evt.event === 'done') {
                finalReceived = true;
                if (prevSpaceRef.current === targetSpace) {
                  const newConvId =
                    typeof evt.data.conversationId === 'string'
                      ? evt.data.conversationId
                      : undefined;
                  if (newConvId) setActiveConvId(newConvId);
                  const finalReply =
                    typeof evt.data.reply === 'string' ? evt.data.reply : accumulated;
                  const toolsUsed = Array.isArray(evt.data.toolsUsed)
                    ? evt.data.toolsUsed.map(String)
                    : [];
                  const mode = typeof evt.data.mode === 'string' ? evt.data.mode : 'ai';
                  const createdAt =
                    typeof evt.data.generatedAt === 'string'
                      ? evt.data.generatedAt
                      : new Date().toISOString();
                  const proposedAction =
                    evt.data.proposedAction && typeof evt.data.proposedAction === 'object'
                      ? (evt.data.proposedAction as AssistantProposedAction)
                      : null;
                  setMessages((cur) => [
                    ...cur,
                    {
                      role: 'assistant',
                      content: finalReply,
                      toolsUsed,
                      mode,
                      createdAt,
                      ...(proposedAction
                        ? { proposedAction, actionStatus: 'pending' as const }
                        : {}),
                    },
                  ]);
                  setStreamingText('');
                  void queryClient.invalidateQueries({
                    queryKey: ['ai-conversations', targetSpace],
                  });
                  notifyIfBackground();
                }
              }
            }
          }

          if (!finalReceived && accumulated && prevSpaceRef.current === targetSpace) {
            setMessages((cur) => [
              ...cur,
              {
                role: 'assistant',
                content: accumulated,
                mode: 'ai',
                createdAt: new Date().toISOString(),
              },
            ]);
            setStreamingText('');
            notifyIfBackground();
          }
        } catch (err) {
          if (
            controller.signal.aborted ||
            (err as { name?: string } | null)?.name === 'AbortError'
          ) {
            return;
          }
          if (!receivedAnyEvent) {
            // Fallback transparente para rota JSON padrão se SSE falhar antes de iniciar.
            try {
              const fallback = await api<AssistantAskResponse>(
                spacePath(targetSpace, '/assistant/ask'),
                {
                  method: 'POST',
                  body: {
                    message: clean,
                    ...(convId ? { conversationId: convId } : {}),
                    history: historyPayload,
                  },
                },
              );
              if (prevSpaceRef.current === targetSpace) {
                if (fallback.conversationId) setActiveConvId(fallback.conversationId);
                setMessages((cur) => [
                  ...cur,
                  {
                    role: 'assistant',
                    content: fallback.reply,
                    toolsUsed: fallback.toolsUsed,
                    mode: fallback.mode,
                    createdAt: fallback.generatedAt,
                    ...(fallback.proposedAction
                      ? {
                          proposedAction: fallback.proposedAction,
                          actionStatus: 'pending' as const,
                        }
                      : {}),
                  },
                ]);
                void queryClient.invalidateQueries({
                  queryKey: ['ai-conversations', targetSpace],
                });
                notifyIfBackground();
              }
            } catch {
              if (prevSpaceRef.current === targetSpace) {
                setMessages((cur) => [
                  ...cur,
                  {
                    role: 'assistant',
                    content: 'Não foi possível enviar sua pergunta agora. Tente novamente.',
                    mode: 'unavailable',
                    createdAt: new Date().toISOString(),
                  },
                ]);
              }
            }
          } else if (prevSpaceRef.current === targetSpace) {
            setMessages((cur) => [
              ...cur,
              {
                role: 'assistant',
                content:
                  accumulated ||
                  'A conexão foi interrompida antes de concluir. Tente enviar novamente.',
                mode: accumulated ? 'ai' : 'unavailable',
                createdAt: new Date().toISOString(),
              },
            ]);
            setStreamingText('');
          }
        } finally {
          if (abortRef.current === controller) {
            abortRef.current = null;
          }
          if (prevSpaceRef.current === targetSpace && !controller.signal.aborted) {
            setIsPending(false);
            setElapsedSeconds(0);
            setStreamingText('');
          }
        }
      };

      void run();
    },
    [spaceId, isPending, queryClient, notifyIfBackground],
  );

  return (
    <AssistantContext.Provider
      value={{
        spaceId,
        isOnline: Boolean(status.data?.enabled && status.data?.available),
        statusData: status.data,
        conversations: conversations.data?.items ?? [],
        activeConvId,
        messages,
        isPending,
        statusLabel,
        streamingText,
        elapsedSeconds: isPending ? elapsedSeconds : 0,
        unreadCount: location.pathname === '/assistente' || widgetOpen ? 0 : unreadCount,
        widgetOpen,
        setWidgetOpen,
        clearUnread,
        send,
        loadConversation,
        newConversation,
        deleteConversation: (id) => deleteConvMutation.mutate(id),
        clearHistory: () => clearHistoryMutation.mutate(),
        updateActionStatus,
        deletingConv: deleteConvMutation.isPending,
        clearingHistory: clearHistoryMutation.isPending,
      }}
    >
      {children}
    </AssistantContext.Provider>
  );
}

export function useAssistant() {
  const ctx = useContext(AssistantContext);
  if (!ctx) throw new Error('useAssistant precisa estar dentro de AssistantProvider');
  return ctx;
}
