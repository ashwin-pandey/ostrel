import type { WorkerLike } from '@ostrel/source-runtime';

/** The part of a Web Worker the factory uses (the real `Worker` satisfies it; tests pass a double). */
export interface WebWorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: never) => void): void;
  terminate(): void;
}

/** A module Web Worker running the sandbox entry. Vite bundles `sandbox.worker.ts` and its WASM into its own chunk. */
export function spawnSandboxWorker(): WebWorkerLike {
  return new Worker(new URL('./sandbox.worker.ts', import.meta.url), { type: 'module' }) as unknown as WebWorkerLike;
}

/**
 * The runner's `spawn` function for the app: one stateless Web Worker per concurrent call, owned and replaced by
 * `createRunner`. `messageerror` (a message the worker could not clone) is reported like any other worker failure, so
 * the runner treats the worker as fatal and starts a fresh one.
 */
export function createWorkerFactory(spawn: () => WebWorkerLike = spawnSandboxWorker): () => WorkerLike {
  return () => {
    const w = spawn();
    let terminated = false;
    return {
      postMessage: (m) => w.postMessage(m),
      onMessage: (cb) => w.addEventListener('message', (e) => cb((e as unknown as MessageEvent).data)),
      onError: (cb) => {
        w.addEventListener('error', (e) => {
          const message = (e as unknown as { message?: string }).message;
          cb(new Error(`sandbox worker failed${message ? `: ${message}` : ''}`));
        });
        w.addEventListener('messageerror', () => cb(new Error('sandbox worker sent a message that could not be read')));
      },
      terminate: () => {
        if (terminated) return;
        terminated = true;
        w.terminate();
      },
    };
  };
}
