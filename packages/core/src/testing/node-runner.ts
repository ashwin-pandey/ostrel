// Node-only: a real sandbox runner on worker_threads, for tests of the source services. Never exported from fakes.ts.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { createRunner, type Runner, type RunnerOptions, type WorkerLike } from '@ostrel/source-runtime';

const entry = fileURLToPath(new URL('./node-runner-entry.ts', import.meta.url));
const tsxLoader = createRequire(import.meta.url).resolve('tsx');

export function spawnNodeSandboxWorker(): WorkerLike {
  const w = new Worker(entry, { execArgv: ['--import', tsxLoader] });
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

export function createNodeTestRunner(opts: RunnerOptions = {}): Runner {
  return createRunner(spawnNodeSandboxWorker, opts);
}
