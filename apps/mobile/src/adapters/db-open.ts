import { prepareDatabase, type DbCryptoPort, type DbPort, type FilePort, type PrepareDeps, type PrepareResult } from '@ostrel/core';

/** The database is an encrypted file whose key is gone: it is never opened and never replaced unless the person chooses to start over. */
export class DatabaseUnreadableError extends Error {
  constructor() {
    super('Your library cannot be opened on this device. It is protected with a key that stays on the phone it was made on, and that key is not here.');
    this.name = 'DatabaseUnreadableError';
  }
}

// A tiny store so the start-up screen can say "Securing your library" while a conversion runs.
type Status = { securing: boolean };
let status: Status = { securing: false };
const listeners = new Set<() => void>();
const setSecuring = (securing: boolean) => {
  if (status.securing === securing) return;
  status = { securing };
  listeners.forEach((l) => l());
};
/** Tests drive the line without running a conversion. */
export const setDbSecuringForTest = setSecuring;
export const getDbPrepareStatus = (): Status => status;
export function subscribeDbPrepare(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export type OpenDatabaseDeps = {
  files: FilePort;
  crypto: DbCryptoPort;
  /** The connection name (the file is `<name>SQLite.db`). */
  name: string;
  /** Where the database file is, relative to the storage root. */
  path: string;
  /** Opens the connection: encrypted or plain. */
  open: (opts: { name: string; encrypted: boolean }) => Promise<DbPort>;
  prepare?: (deps: PrepareDeps) => Promise<PrepareResult>;
};

/**
 * Lets core bring the database file to an encrypted one that opens (decision D9) and then opens it. An unreadable file stops the
 * start with `DatabaseUnreadableError` (nothing is created over it); when a conversion is not possible right now (no room, or the
 * copy did not verify) the app runs on the plain file this time and tries again at the next start.
 */
export async function openDatabase(deps: OpenDatabaseDeps): Promise<DbPort> {
  const prepare = deps.prepare ?? prepareDatabase;
  let result: PrepareResult;
  try {
    result = await prepare({
      files: deps.files,
      crypto: deps.crypto,
      path: deps.path,
      onStep: () => setSecuring(true),
    });
  } catch (error) {
    // A native step that fails (the export, the key) must never take the app down: look at what the file is now. A plain file
    // is opened as such this time (and the conversion is tried again at the next start); a file that is already encrypted is
    // opened encrypted; anything else (or no way to tell) stops the start with the original error and opens nothing.
    result = await settleAfterFailure(deps, error);
  } finally {
    setSecuring(false);
  }
  if (result === 'unreadable') throw new DatabaseUnreadableError();
  return deps.open({ name: deps.name, encrypted: result !== 'cannot-convert' });
}

async function settleAfterFailure(deps: OpenDatabaseDeps, error: unknown): Promise<PrepareResult> {
  try {
    const info = await deps.crypto.inspect(deps.path);
    if (info.kind === 'plain') return 'cannot-convert';
    if (info.kind === 'encrypted') return 'ready';
  } catch {
    // fall through: the state cannot be read
  }
  throw error;
}
