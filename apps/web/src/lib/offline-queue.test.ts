// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { enqueueEntry, flushQueue, queued } from './offline-queue';

describe('offline-queue flushQueue mutex', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('sends each queued entry exactly once when called concurrently', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        calls++;
        await gate;
        return new Response(JSON.stringify({ id: 'tx-1' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );

    enqueueEntry('space-1', { description: 'Café', amount: 800 });
    const p1 = flushQueue();
    const p2 = flushQueue();
    release();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1).toEqual({ sent: 1, rejected: [] });
    expect(r2).toEqual({ sent: 1, rejected: [] });
    expect(queued()).toEqual([]);
  });
});
