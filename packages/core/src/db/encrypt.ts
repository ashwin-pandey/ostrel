import type { DbCryptoPort, FilePort } from '../ports';

// Moving the database to an encrypted file (decision D9, ITT-98). Runs before anything opens the database. Core only decides and
// orders the steps; the key and the SQLite work are the platform's (DbCryptoPort), and the key never reaches this code.

export type PrepareResult =
  /** An encrypted database that opens: nothing to do. */
  | 'ready'
  /** No database yet: a key was made; the platform creates the encrypted file when it first opens it. */
  | 'created'
  /** A plain database was converted. */
  | 'converted'
  /** An encrypted file exists but does not open (the key is gone or wrong, or the file is damaged). Nothing was changed. */
  | 'unreadable'
  /** The conversion was not possible now (not enough free space, or the copy did not verify). The plain database is untouched. */
  | 'cannot-convert';

export type EncryptStep = 'key' | 'export' | 'verify' | 'swap' | 'cleanup';

type Marker = 'started' | 'key' | 'exported' | 'verified' | 'swapped';
const ORDER: Marker[] = ['started', 'key', 'exported', 'verified', 'swapped'];

/** Free space needed, as a multiple of the database size: the copy plus slack. */
export const SPACE_FACTOR = 2.5;

export type PrepareDeps = { files: FilePort; crypto: DbCryptoPort; path: string; onStep?: (step: EncryptStep) => void };

const enc = new TextEncoder();
const dec = new TextDecoder();

const names = (path: string) => ({
  work: `${path}.enc-work`,
  marker: `${path}.enc-state`,
  markerTmp: `${path}.enc-state.tmp`,
  sidecars: [`${path}-wal`, `${path}-shm`, `${path}-journal`],
});

/**
 * Looks at the database file and the key and does what is needed so that the database is an encrypted file that opens, without
 * ever losing a row: the plain original is replaced only by a copy that was opened with the key and checked table by table, in one
 * atomic step. A marker file after every step lets a restart after a kill carry on; every step re-checks what it depends on, so a
 * half-written copy is never trusted. Never creates a new database over an unreadable one: that is `startFresh`, and only when
 * the person asks for it.
 */
export async function prepareDatabase(deps: PrepareDeps): Promise<PrepareResult> {
  const { files, crypto, path } = deps;
  const n = names(path);
  const main = await crypto.inspect(path);
  const marked = await readMarker(files, n.marker);

  if (main.kind === 'missing') {
    // A verified copy waiting for its swap (killed inside a swap that was not atomic) is put in place; otherwise this is a first
    // launch or a reinstall: a fresh key (any key left behind by a deleted app is replaced), and the platform creates the file.
    if (marked && (marked === 'verified' || marked === 'swapped') && (await files.stat(n.work))) {
      const w = await crypto.inspect(n.work);
      if (w.kind === 'encrypted' && w.integrity === 'ok') {
        deps.onStep?.('swap');
        await files.replace(n.work, path);
        deps.onStep?.('cleanup');
        await cleanup(files, path);
        return 'converted';
      }
    }
    await removeAll(files, [n.work, n.markerTmp, n.marker]);
    await crypto.createKey();
    return 'created';
  }

  if (main.kind === 'unreadable') return 'unreadable'; // never touched

  if (main.kind === 'encrypted') {
    // Normal, or a conversion that was killed after the swap: only the leftovers go.
    if (marked !== null || (await files.stat(n.work)) || (await files.stat(n.markerTmp))) {
      deps.onStep?.('cleanup');
      await cleanup(files, path);
    }
    return 'ready';
  }

  return convert(deps, marked);
}

async function convert(deps: PrepareDeps, marked: Marker | null): Promise<PrepareResult> {
  const { files, crypto, path } = deps;
  const n = names(path);
  const step = (s: EncryptStep) => deps.onStep?.(s);

  if (marked === null) {
    const size = (await files.stat(path))?.size ?? 0;
    if ((await files.freeBytes()) < size * SPACE_FACTOR) return 'cannot-convert'; // nothing has been changed, not even a key
    await advance(files, n, null, 'started');
  }
  let at: Marker = marked ?? 'started';

  step('key');
  if ((await crypto.keyState()) === 'absent') await crypto.createKey();
  at = await advance(files, n, at, 'key');

  // A copy is trusted only if its marker says the export finished, and even then it is verified below before it is used.
  const resumable = (at === 'exported' || at === 'verified') && (await files.stat(n.work)) !== null;
  if (!resumable || !(await verifies(crypto, path, n.work))) {
    await files.remove(n.work);
    step('export');
    await crypto.exportEncrypted(path, n.work);
    at = await advance(files, n, at === 'verified' || at === 'exported' ? 'key' : at, 'exported');
  }

  step('verify');
  if (!(await verifies(crypto, path, n.work))) {
    await removeAll(files, [n.work, n.marker, n.markerTmp]); // the plain database stays; the next start begins again
    return 'cannot-convert';
  }
  at = await advance(files, n, at, 'verified');

  step('swap');
  await files.replace(n.work, path); // one atomic step: the plain file is unlinked as the encrypted one takes its name
  await advance(files, n, at, 'swapped');

  step('cleanup');
  await cleanup(files, path);
  return 'converted';
}

/** The copy opens with the key, passes the integrity check and holds the same tables, row counts and version as the original. */
async function verifies(crypto: DbCryptoPort, original: string, copy: string): Promise<boolean> {
  const c = await crypto.inspect(copy);
  if (c.kind !== 'encrypted' || c.integrity !== 'ok') return false;
  const o = await crypto.inspect(original);
  if (o.kind !== 'plain') return false;
  if (c.userVersion !== o.userVersion) return false;
  const a = Object.keys(o.tables).sort();
  const b = Object.keys(c.tables).sort();
  return a.length === b.length && a.every((t, i) => t === b[i] && o.tables[t] === c.tables[t]);
}

async function readMarker(files: FilePort, marker: string): Promise<Marker | null> {
  if (!(await files.stat(marker))) return null;
  try {
    const v = (JSON.parse(dec.decode(await files.read(marker))) as { step?: unknown }).step;
    return ORDER.includes(v as Marker) ? (v as Marker) : 'started';
  } catch {
    return 'started'; // a torn marker: trust nothing, redo
  }
}

/** Moves the marker forward (never back), written to a temporary file first so it is never torn. */
async function advance(files: FilePort, n: ReturnType<typeof names>, current: Marker | null, next: Marker): Promise<Marker> {
  if (current !== null && ORDER.indexOf(current) >= ORDER.indexOf(next)) return current;
  await files.write(n.markerTmp, enc.encode(JSON.stringify({ step: next })));
  await files.replace(n.markerTmp, n.marker);
  return next;
}

const removeAll = async (files: FilePort, paths: string[]) => {
  for (const p of paths) await files.remove(p);
};

/** Removes what a conversion leaves: the old plain file's sidecars, the working copy, the marker (last). */
async function cleanup(files: FilePort, path: string): Promise<void> {
  const n = names(path);
  await removeAll(files, [...n.sidecars, n.work, n.markerTmp, n.marker]);
}

/**
 * The person chose to start over because the database cannot be opened (the key is gone): removes the old file and its leftovers,
 * and anything in `scrub`, forgets the old key and makes a new one. The next start finds no database and creates an empty one.
 */
export async function startFresh(deps: { files: FilePort; crypto: DbCryptoPort; path: string; scrub?: string[] }): Promise<void> {
  const { files, crypto, path } = deps;
  const n = names(path);
  await removeAll(files, [path, ...n.sidecars, n.work, n.markerTmp, n.marker, ...(deps.scrub ?? [])]);
  await crypto.deleteKey();
  await crypto.createKey();
}
