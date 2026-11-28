// Worker entry for core's tests: the sandbox worker with the `html` namespace, as an app's worker would have it.
import { parentPort } from 'node:worker_threads';
import { createHtmlHost, serveWorker } from '@ostrel/source-runtime';

if (!parentPort) throw new Error('not a worker');
const port = parentPort;
serveWorker({ postMessage: (m) => port.postMessage(m), onMessage: (cb) => port.on('message', cb) }, { localHost: createHtmlHost() });
