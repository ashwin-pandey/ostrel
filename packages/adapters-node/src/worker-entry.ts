// Entry point of the Node `worker_threads` worker used by tools and tests (apps use their own platform worker).
import { parentPort, workerData } from 'node:worker_threads';
import { createHtmlHost, serveWorker } from '@ostrel/source-runtime';

if (!parentPort) throw new Error('not a worker');
const port = parentPort;
const mode = (workerData as { mode?: string } | null)?.mode;

if (mode === 'hang') {
  // A worker stuck outside the sandbox: it never answers, only terminate() stops it.
  for (;;) {
    /* spin */
  }
} else if (mode === 'crash') {
  process.exit(3);
} else {
  serveWorker(
    {
      postMessage: (m) => port.postMessage(m),
      onMessage: (cb) => port.on('message', cb),
    },
    { localHost: createHtmlHost() }, // the `html` namespace runs inside the worker, like on a device
  );
}
