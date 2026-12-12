/// <reference lib="webworker" />
// Entry of the sandbox Web Worker (see worker-factory.ts). Stateless: every message carries the whole call, and the
// WASM engine is created lazily inside the sandbox, so it does not matter which worker instance gets which message.
import { createHtmlHost, serveWorker } from '@ostrel/source-runtime';

serveWorker(
  {
    postMessage: (m) => self.postMessage(m),
    onMessage: (cb) => self.addEventListener('message', (e) => cb((e as MessageEvent).data)),
  },
  { localHost: createHtmlHost() }, // the `html` namespace runs in the worker, as in the Node entry
);
