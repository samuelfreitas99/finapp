import { describe, expect, it } from 'vitest';
import { createRateLimiter } from './rate-limit';

describe('createRateLimiter', () => {
  it('blocks requests over max within the window and resets after expiry', () => {
    let now = 10_000;
    const limiter = createRateLimiter({ max: 2, windowMs: 60_000, now: () => now });

    expect(limiter.check('u1')).toEqual({ allowed: true, retryAfterSeconds: 0 });
    now += 10_000;
    expect(limiter.check('u1')).toEqual({ allowed: true, retryAfterSeconds: 0 });

    const blocked = limiter.check('u1');
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBe(50);

    // Outra chave tem balde próprio.
    expect(limiter.check('u2').allowed).toBe(true);

    now += 50_001;
    expect(limiter.check('u1').allowed).toBe(true);
  });
});
