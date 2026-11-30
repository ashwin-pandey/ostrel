import type { ClockPort, DbCryptoPort, HttpPort, JvmPort, Ports } from '@ostrel/core';
import { createIosDb } from './adapters/db';
import { createIosDbCrypto, DB_PATH } from './adapters/dbcrypto';
import { openDatabase } from './adapters/db-open';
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

export async function openIosPorts(opts: { http?: HttpPort; jvm?: JvmPort; dbCrypto?: DbCryptoPort } = {}): Promise<Ports> {
  const files = createIosFiles();
  const dbCrypto = opts.dbCrypto ?? createIosDbCrypto();
  return {
    // Decision D9: core first brings the file to an encrypted one that opens (converting a plain database, never losing a row),
    // and only then is it opened. An unreadable file stops the start with DatabaseUnreadableError.
    db: await openDatabase({ files, crypto: dbCrypto, name: 'ostrel', path: DB_PATH, open: ({ name, encrypted }) => createIosDb({ name, encrypted }) }),
    dbCrypto,
    files,
    secrets: createIosSecrets(),
    clock: realClock,
    http: opts.http ?? createIosHttp(),
    // Android extensions (decision D8). Always present: a build without the runtime reports `unavailable` from `status()`,
    // which core turns into a plain message, instead of pretending that the platform has no such port.
    jvm: opts.jvm ?? createIosJvm(undefined, { keepAwake: createSystem().keepAwake }),
  };
}
