/**
 * Formata centavos inteiros em real brasileiro (`R$ 1.234,56` / `-R$ 12,34`)
 * usando aritmética puramente inteira, para evitar confusão de escala (100×) na IA.
 */
export function formatBrlForAi(cents: number): string {
  const safe = Number.isFinite(cents) ? Math.trunc(cents) : 0;
  const neg = safe < 0;
  const abs = Math.abs(safe);
  const reais = Math.floor(abs / 100);
  const centavos = String(abs % 100).padStart(2, '0');
  const intFormatted = String(reais).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${neg ? '-' : ''}R$ ${intFormatted},${centavos}`;
}

export interface ShortTtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  clear(): void;
}

/**
 * Cache leve em memória com expiração por tempo e limite de entradas (FIFO/LRU simples).
 * Útil para evitar chamadas repetidas ao Ollama em abas reabertas em poucos minutos.
 */
export function createShortTtlCache<T>(ttlMs: number, maxEntries = 100): ShortTtlCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>();

  return {
    get(key: string): T | undefined {
      const hit = store.get(key);
      if (!hit) return undefined;
      if (Date.now() > hit.expiresAt) {
        store.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T): void {
      if (store.has(key)) store.delete(key);
      while (store.size >= maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
    },
    clear(): void {
      store.clear();
    },
  };
}
