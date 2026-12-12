import { startFresh, type DbCryptoPort, type FilePort } from '@ostrel/core';
import { createIosDbCrypto, DB_PATH } from './adapters/dbcrypto';
import { createIosFiles } from './adapters/files';

/**
 * The person chose to start over because the library cannot be opened (its key is not on this phone): the database file and its
 * leftovers go, the old key is forgotten and a new one is made. The next start creates an empty library. Only ever called after
 * the person confirmed.
 */
export async function startFreshDatabase(deps: { files?: FilePort; crypto?: DbCryptoPort } = {}): Promise<void> {
  await startFresh({ files: deps.files ?? createIosFiles(), crypto: deps.crypto ?? createIosDbCrypto(), path: DB_PATH });
}
