import { Maximize2, Sparkles, X } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { useAssistant } from '../lib/assistant-context';
import { ChatPanel } from '../pages/assistant/ChatPanel';

/**
 * Caixa flutuante do assistente financeiro:
 * - Desktop: card elevado no canto inferior direito (390×560).
 * - Mobile: bottom sheet responsivo com backdrop e safe-area.
 * Mantém o estado e o streaming mesmo quando a pessoa navega entre páginas.
 */
export function FloatingAssistant() {
  const { pathname } = useLocation();
  const { isPending, elapsedSeconds, unreadCount, widgetOpen, setWidgetOpen } = useAssistant();

  if (pathname === '/assistente' || pathname === '/lancar') return null;

  return (
    <>
      {widgetOpen && (
        <>
          <div
            className="assistant-backdrop"
            aria-hidden="true"
            onClick={() => setWidgetOpen(false)}
          />
          <aside className="assistant-drawer" role="dialog" aria-label="Assistente financeiro">
            <header className="assistant-drawer__head">
              <div className="assistant-drawer__title">
                <Sparkles size={16} aria-hidden="true" />
                <strong>Assistente</strong>
              </div>
              <div className="assistant-drawer__actions">
                <Link
                  to="/assistente"
                  className="icon-btn"
                  aria-label="Abrir em tela cheia"
                  onClick={() => setWidgetOpen(false)}
                >
                  <Maximize2 size={17} aria-hidden="true" />
                </Link>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="Fechar assistente"
                  onClick={() => setWidgetOpen(false)}
                >
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
            </header>
            <ChatPanel compact />
          </aside>
        </>
      )}

      {!widgetOpen && (
        <button
          type="button"
          className={isPending ? 'assistant-fab assistant-fab--busy' : 'assistant-fab'}
          aria-label="Abrir assistente financeiro"
          onClick={() => setWidgetOpen(true)}
        >
          <Sparkles size={18} aria-hidden="true" />
          {isPending ? (
            <span className="assistant-fab__label num">Pensando… {elapsedSeconds}s</span>
          ) : (
            <span className="assistant-fab__label">Assistente</span>
          )}
          {unreadCount > 0 && !isPending && (
            <span className="assistant-fab__badge" aria-label={`${unreadCount} resposta pronta`}>
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>
      )}
    </>
  );
}
