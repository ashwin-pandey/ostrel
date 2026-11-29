import type { ClockPort, HttpPort, JvmPort, Ports } from '@ostrel/core';
import { createIosDb } from './adapters/db';
import { createIosFiles } from './adapters/files';
import { createIosHttp } from './adapters/http';
import { createIosJvm } from './adapters/jvm';
import { createSystem } from './adapters/system';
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

export async function openIosPorts(opts: { http?: HttpPort; jvm?: JvmPort } = {}): Promise<Ports> {
  return {
    db: await createIosDb({ name: 'ostrel' }),
    files: createIosFiles(),
    secrets: createIosSecrets(),
    clock: realClock,
    http: opts.http ?? createIosHttp(),
    // Android extensions (decision D8). Always present: a build without the runtime reports `unavailable` from `status()`,
    // which core turns into a plain message, instead of pretending that the platform has no such port.
    jvm: opts.jvm ?? createIosJvm(undefined, { keepAwake: createSystem().keepAwake }),
  };
}
