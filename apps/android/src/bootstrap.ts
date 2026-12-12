import { createCore, type Core, type Ports } from '@ostrel/core';
import type { Runner } from '@ostrel/source-runtime';
import { formatBuildInfo, type BuildInfo } from '@ostrel/ui';
import { createErrorLog, instrumentCore } from './diagnostics';
import { createResilientRunner, type ResilientRunner } from './lifecycle';

/** At most four sandbox workers and four source calls at once on Android (phones have more memory headroom than the iOS limit of two). */
export const MAX_WORKERS = 4;

export type BootstrapDeps = {
  /** Opens the database and builds the five ports. Rejects when the database cannot be opened. */
  openPorts(): Promise<Ports>;
  /** Builds the sandbox runner (the app passes the Web Worker factory). */
  createRunner(opts: { maxWorkers: number }): Runner;
  /** Marks a storage-root-relative folder as excluded from iCloud and device backups (downloads and the image cache can be fetched again; the database cannot). */
  excludeFromBackup?(path: string): Promise<void>;
};

/** Folders that are never backed up. */
export const BACKUP_EXCLUDED = ['downloads', 'cache/images'] as const;

export type Bootstrap = {
  /** One Core per page load; a failed start is forgotten so the next call (Retry) tries again. */
  bootstrap(): Promise<Core>;
  /** The runner of the started core, for the resume hook; undefined before a successful start. */
  runner(): ResilientRunner | undefined;
};

export function createBootstrap(deps: BootstrapDeps): Bootstrap {
  let started: Promise<Core> | undefined;
  let runner: ResilientRunner | undefined;
  return {
    bootstrap() {
      started ??= (async () => {
        const ports = await deps.openPorts();
        if (deps.excludeFromBackup) {
          for (const dir of BACKUP_EXCLUDED) {
            try {
              await ports.files.mkdir(dir);
              await deps.excludeFromBackup(dir);
            } catch {
              // a backup setting must never stop the app from starting
            }
          }
        }
        const r = createResilientRunner(() => deps.createRunner({ maxWorkers: MAX_WORKERS }));
        try {
          const core = await createCore(ports, { runner: r, maxConcurrentCalls: MAX_WORKERS });
          runner = r;
          return instrumentCore(core, createErrorLog(ports.files, () => ports.clock.now()));
        } catch (e) {
          r.dispose();
          throw e;
        }
      })();
      started.catch(() => {
        started = undefined;
      });
      return started;
    },
    runner: () => runner,
  };
}

/** Text a person can paste into a bug report. No addresses: repository and source URLs are the user's business. */
export function buildDiagnostics(info: { appVersion: string; osVersion: string; error: unknown; buildInfo?: BuildInfo }): string {
  const e = info.error;
  const name = e instanceof Error ? e.name : typeof e;
  const message = (e instanceof Error ? e.message : String(e)).replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '[address removed]').replace(/\/[^\s/]+(?:\/[^\s/]+)+/g, '[path removed]');
  // The same block About copies (the runtime is not asked here: core is not up when this runs).
  if (info.buildInfo) return [formatBuildInfo({ buildInfo: info.buildInfo, device: { osVersion: info.osVersion, model: '' }, runtime: null }), `${name}: ${message}`].join('\n');
  return [`Ostrel ${info.appVersion}`, info.osVersion, `${name}: ${message}`].join('\n');
}
