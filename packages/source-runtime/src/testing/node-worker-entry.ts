// Entry point of the Node `worker_threads` worker used by the runner tests.
import { parentPort, workerData } from 'node:worker_threads';
import { serveWorker } from '../worker';

if (!parentPort) throw new Error('not a worker');
const port = parentPort;

if ((workerData as { mode?: string } | null)?.mode === 'hang') {
  // A worker that is stuck outside the sandbox (never answers); only terminate() stops it.
  for (;;) {
    /* spin */
  }
} else if ((workerData as { mode?: string } | null)?.mode === 'crash') {
  process.exit(3);
} else {
  serveWorker({
    postMessage: (m) => port.postMessage(m),
    onMessage: (cb) => port.on('message', cb),
  });
}
