import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { WorkerLike } from '@ostrel/source-runtime';

export type NodeWorkerMode = 'normal' | 'hang' | 'crash';

const entry = fileURLToPath(new URL('./worker-entry.ts', import.meta.url));
const tsxLoader = createRequire(import.meta.url).resolve('tsx');

/**
 * Spawns `worker_threads` workers that run `serveWorker`, for Node tests and tools. `modes` lets a test make the first
 * workers misbehave (`hang`, `crash`); later ones are normal. The entry is TypeScript loaded through tsx, so this is
 * for the repository's own tooling, not for a shipped Node app.
 */
export function createNodeWorkerFactory(opts: { modes?: NodeWorkerMode[] } = {}): () => WorkerLike {
  const modes = [...(opts.modes ?? [])];
  return () => {
    const w = new Worker(entry, { execArgv: ['--import', tsxLoader], workerData: { mode: modes.shift() ?? 'normal' } });
    return {
      postMessage: (m) => w.postMessage(m),
      onMessage: (cb) => void w.on('message', cb),
      onError: (cb) => {
        w.on('error', cb);
        w.on('exit', (code) => cb(new Error(`worker exited with code ${code}`)));
      },
      terminate: () => void w.terminate(),
    };
  };
}
