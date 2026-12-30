export type AiTaskPriority = 'high' | 'low';

interface QueueItem {
  run: () => void;
  cancel: (reason: Error) => void;
  signal?: AbortSignal | undefined;
  onAbort?: (() => void) | undefined;
}

function makeAbortError(): Error {
  return Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

export interface PriorityQueue {
  enqueue<T>(priority: AiTaskPriority, fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  readonly size: number;
  readonly running: number;
}

/**
 * Fila de prioridade em processo para o Ollama (concorrência padrão `1`).
 * Requisições interativas (`high`: chat, quick-entry, comprovante, PDF) passam sempre
 * na frente de tarefas em lote (`low`: importação em chunks, resumos automáticos).
 */
export function createPriorityQueue(concurrency = 1): PriorityQueue {
  const limit = Math.max(1, Math.trunc(concurrency));
  const highQueue: QueueItem[] = [];
  const lowQueue: QueueItem[] = [];
  let runningCount = 0;

  const removeItem = (item: QueueItem) => {
    const hi = highQueue.indexOf(item);
    if (hi >= 0) {
      highQueue.splice(hi, 1);
      return true;
    }
    const lo = lowQueue.indexOf(item);
    if (lo >= 0) {
      lowQueue.splice(lo, 1);
      return true;
    }
    return false;
  };

  const pump = () => {
    while (runningCount < limit) {
      const next = highQueue.shift() ?? lowQueue.shift();
      if (!next) return;
      if (next.signal && next.onAbort) {
        next.signal.removeEventListener('abort', next.onAbort);
      }
      if (next.signal?.aborted) {
        next.cancel(makeAbortError());
        continue;
      }
      runningCount += 1;
      next.run();
    }
  };

  return {
    get size() {
      return highQueue.length + lowQueue.length;
    },
    get running() {
      return runningCount;
    },
    enqueue<T>(priority: AiTaskPriority, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) {
        return Promise.reject(makeAbortError());
      }
      return new Promise<T>((resolve, reject) => {
        const item: QueueItem = {
          signal,
          cancel: (err) => reject(err),
          run: () => {
            Promise.resolve()
              .then(fn)
              .then(resolve, reject)
              .finally(() => {
                runningCount -= 1;
                pump();
              });
          },
        };
        if (signal) {
          const onAbort = () => {
            if (removeItem(item)) {
              reject(makeAbortError());
            }
          };
          item.onAbort = onAbort;
          signal.addEventListener('abort', onAbort, { once: true });
        }
        if (priority === 'high') {
          highQueue.push(item);
        } else {
          lowQueue.push(item);
        }
        pump();
      });
    },
  };
}
