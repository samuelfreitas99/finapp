import { describe, expect, it } from 'vitest';
import { createPriorityQueue } from './queue';

describe('AI priority queue (20.2)', () => {
  it('runs concurrency 1 and dispatches high priority ahead of queued low priority', async () => {
    const queue = createPriorityQueue(1);
    const order: string[] = [];
    let releaseFirst: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });

    const first = queue.enqueue('low', async () => {
      order.push('low-1:start');
      markStarted?.();
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      order.push('low-1:end');
      return 'low-1';
    });

    const low2 = queue.enqueue('low', async () => {
      order.push('low-2');
      return 'low-2';
    });

    const high1 = queue.enqueue('high', async () => {
      order.push('high-1');
      return 'high-1';
    });

    const high2 = queue.enqueue('high', async () => {
      order.push('high-2');
      return 'high-2';
    });

    expect(queue.running).toBe(1);
    expect(queue.size).toBe(3);

    await firstStarted;
    releaseFirst?.();
    const results = await Promise.all([first, low2, high1, high2]);
    expect(results).toEqual(['low-1', 'low-2', 'high-1', 'high-2']);
    expect(order).toEqual(['low-1:start', 'low-1:end', 'high-1', 'high-2', 'low-2']);
    expect(queue.running).toBe(0);
    expect(queue.size).toBe(0);
  });

  it('aborts queued task without executing it and keeps draining queue', async () => {
    const queue = createPriorityQueue(1);
    const ran: string[] = [];
    let releaseFirst: (() => void) | undefined;

    const p1 = queue.enqueue('low', async () => {
      ran.push('first');
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    });

    const controller = new AbortController();
    const aborted = queue.enqueue(
      'low',
      async () => {
        ran.push('should-not-run');
      },
      controller.signal,
    );

    const p3 = queue.enqueue('low', async () => {
      ran.push('third');
    });

    controller.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });

    releaseFirst?.();
    await Promise.all([p1, p3]);
    expect(ran).toEqual(['first', 'third']);
  });
});
