import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { SourcePkgRow } from '../db/schema';
import type { Ports } from '../ports';

/** The package could not be started in the JVM; the message is for the person (it ends with the reason). */
export class ExtensionLoadError extends Error {
  readonly code = 'LOAD_FAILED';
  constructor(reason: string, cause?: unknown) {
    super(`could not start this extension: ${reason}`, cause === undefined ? undefined : { cause });
    this.name = 'ExtensionLoadError';
  }
}

export interface JvmPackageLoader {
  /**
   * Makes sure the JVM has this package loaded in its current launch: loads the stored APK (with the hash pinned at install)
   * when it has not, or when `force` says the JVM reported it lost. Concurrent callers share one load. Throws
   * {@link ExtensionLoadError}; a disabled, revoked or missing package is never loaded.
   */
  ensure(pkg: string, opts?: { force?: boolean; signal?: AbortSignal }): Promise<void>;
  /** The package was uninstalled or replaced: whatever is remembered about it is dropped. */
  forget(pkg: string): void;
}

type Loaded = { launch: string; version: number; sha: string };

/** True for the jar's "package not loaded" answer, however the adapter words it. */
export function isNotLoaded(e: unknown): boolean {
  const code = (e as { code?: unknown } | null)?.code;
  if (code === 'not_loaded') return true;
  return e instanceof Error && /is not loaded|not_loaded/.test(e.message);
}

/**
 * Loads installed Android packages into the on-device JVM again whenever it has forgotten them (a restart, a suspend, the
 * restart limiter): an `apk.load` happens at install time only, so a new JVM knows nothing. Before the first call of a package in a
 * launch, and after a `not_loaded` answer, the stored APK goes in again. Its hash is the one pinned at install, so a file that was
 * changed on disk is refused here and by the jar.
 */
export function createJvmLoader(ports: Ports): JvmPackageLoader {
  const { db, files } = ports;
  const loaded = new Map<string, Loaded>();
  const inflight = new Map<string, Promise<void>>();

  async function rowFor(pkg: string): Promise<SourcePkgRow> {
    const row = (await db.query<SourcePkgRow & { key_changed: number }>(
      "SELECT p.*, COALESCE(r.key_changed, 0) AS key_changed FROM source_pkg p LEFT JOIN repo r ON r.id = p.repo_id WHERE p.pkg_id = ? AND p.backend = 'jvm' AND p.enabled = 1 AND p.trusted_at IS NOT NULL ORDER BY p.id DESC",
      [pkg],
    ))[0];
    if (!row) throw new ExtensionLoadError('it is not installed, or it is switched off');
    if ((row as { key_changed: number }).key_changed === 1) throw new ExtensionLoadError('its repository changed its signing key and has to be added again');
    return row;
  }

  async function load(pkg: string, row: SourcePkgRow, launch: string): Promise<void> {
    const jvm = ports.jvm;
    if (!jvm) throw new ExtensionLoadError('this device has no extension runtime');
    const pinned = (row.apk_sha256 ?? row.sha256).toLowerCase();
    const path = `sources/${row.signing_key}/${row.pkg_id}/${row.version}/package.apk`;
    let bytes: Uint8Array;
    try {
      bytes = await files.read(path);
    } catch (e) {
      throw new ExtensionLoadError('its stored file is missing, install it again', e);
    }
    if (bytesToHex(sha256(bytes)) !== pinned) throw new ExtensionLoadError('its stored file does not match the one that was installed, install it again');
    try {
      await jvm.installApk({ path, sha256: pinned, pkg });
    } catch (e) {
      throw new ExtensionLoadError(e instanceof Error && e.message ? e.message.slice(0, 200) : 'the runtime refused to load it', e);
    }
    loaded.set(pkg, { launch, version: row.version, sha: pinned });
  }

  return {
    async ensure(pkg, opts = {}) {
      const jvm = ports.jvm;
      if (!jvm) throw new ExtensionLoadError('this device has no extension runtime');
      const row = await rowFor(pkg); // every call checks that the package may run at all
      const launch = (await jvm.status()).launchId ?? 'app-run';
      const known = loaded.get(pkg);
      const current = known !== undefined && known.launch === launch && known.version === row.version && known.sha === (row.apk_sha256 ?? row.sha256).toLowerCase();
      if (current && !opts.force) return;
      let run = inflight.get(pkg);
      if (!run) {
        run = load(pkg, row, launch).finally(() => {
          if (inflight.get(pkg) === run) inflight.delete(pkg);
        });
        run.catch(() => undefined);
        inflight.set(pkg, run);
      }
      if (opts.signal?.aborted) throw Object.assign(new Error('the call was aborted'), { name: 'AbortError' });
      await run;
    },
    forget(pkg) {
      loaded.delete(pkg);
      inflight.delete(pkg);
    },
  };
}
