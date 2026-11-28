import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { WorkerLike } from '../runner';

const entry = fileURLToPath(new URL('./node-worker-entry.ts', import.meta.url));
const tsxLoader = createRequire(import.meta.url).resolve('tsx');

/** Adapts a Node `worker_threads` Worker to `WorkerLike` (tests only; the app uses Web Workers). */
export function spawnNodeWorker(mode: 'normal' | 'hang' | 'crash' = 'normal'): WorkerLike {
  const w = new Worker(entry, { execArgv: ['--import', tsxLoader], workerData: { mode } });
  return {
    postMessage: (m) => w.postMessage(m),
    onMessage: (cb) => void w.on('message', cb),
    onError: (cb) => {
      w.on('error', cb);
      w.on('exit', (code) => cb(new Error(`worker exited with code ${code}`)));
    },
    terminate: () => void w.terminate(),
  };
}
