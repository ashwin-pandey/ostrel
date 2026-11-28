import type { ClockPort, HttpPort, Ports } from '@ostrel/core';
import { createIosDb } from './adapters/db';
import { createIosFiles } from './adapters/files';
import { createIosHttp } from './adapters/http';
import { createIosSecrets } from './adapters/secrets';

const realClock: ClockPort = {
  now: () => new Date(),
  sleep: (ms, signal) =>
    new Promise((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(signal.reason ?? new Error('aborted'));
      });
    }),
  setTimer: (fn, ms) => {
    const t = setTimeout(fn, ms);
    return () => clearTimeout(t);
  },
};

export async function openIosPorts(opts: { http?: HttpPort } = {}): Promise<Ports> {
  return {
    db: await createIosDb({ name: 'ostrel' }),
    files: createIosFiles(),
    secrets: createIosSecrets(),
    clock: realClock,
    http: opts.http ?? createIosHttp(),
  };
}
