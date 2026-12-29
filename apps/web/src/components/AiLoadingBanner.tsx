import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface AiLoadingBannerProps {
  label: string;
  hint?: string | undefined;
  compact?: boolean | undefined;
}

/**
 * Feedback padronizado para qualquer ação que aguarda resposta da IA ou processamento
 * (importação, PDF, comprovante, orientação, resumos e sugestões), com cronômetro ao vivo.
 */
export function AiLoadingBanner({ label, hint, compact = false }: AiLoadingBannerProps) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsed(Math.max(1, Math.floor((Date.now() - started) / 1000)));
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  return (
    <div
      className={compact ? 'ai-loading ai-loading--compact' : 'ai-loading'}
      role="status"
      aria-live="polite"
    >
      <span className="ai-loading__icon" aria-hidden="true">
        <Sparkles size={compact ? 14 : 16} />
      </span>
      <span className="ai-loading__body">
        <span className="ai-loading__line">
          <strong>{label}</strong>
          {elapsed > 0 && <span className="ai-loading__time num">{elapsed}s</span>}
        </span>
        {hint && <span className="ai-loading__hint">{hint}</span>}
      </span>
    </div>
  );
}
