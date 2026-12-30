export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check: (key: string) => RateLimitResult;
  reset: (key?: string) => void;
}

/**
 * Limitador de requisições em memória por chave (janela deslizante).
 * Limpa automaticamente entradas expiradas para evitar crescimento sem limite.
 */
export function createRateLimiter({
  max,
  windowMs,
  now = () => Date.now(),
}: {
  max: number;
  windowMs: number;
  now?: () => number;
}): RateLimiter {
  const buckets = new Map<string, number[]>();
  let ops = 0;

  const prune = (t: number) => {
    const cutoff = t - windowMs;
    for (const [k, list] of buckets) {
      const kept = list.filter((ts) => ts > cutoff);
      if (kept.length === 0) buckets.delete(k);
      else if (kept.length !== list.length) buckets.set(k, kept);
    }
  };

  return {
    check(key: string): RateLimitResult {
      const t = now();
      if (++ops % 200 === 0) prune(t);
      const cutoff = t - windowMs;
      const current = (buckets.get(key) ?? []).filter((ts) => ts > cutoff);
      if (current.length >= max) {
        const oldest = current[0] ?? t;
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - t) / 1000));
        buckets.set(key, current);
        return { allowed: false, retryAfterSeconds };
      }
      current.push(t);
      buckets.set(key, current);
      return { allowed: true, retryAfterSeconds: 0 };
    },
    reset(key?: string) {
      if (key === undefined) buckets.clear();
      else buckets.delete(key);
    },
  };
}
