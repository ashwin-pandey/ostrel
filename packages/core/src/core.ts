import type { Runner } from '@ostrel/source-runtime';
import { runMigrations, type Migration } from './db/migrate';
import { MIGRATIONS } from './db/migrations';
import { createStubCore, type Core } from './core-api';
import { createBrowseService } from './browse/browse-service';
import { createBackupService } from './backup/backup-service';
import { createCategoryService } from './library/categories';
import { createHistoryService } from './history/history-service';
import { createLibraryService } from './library/library-service';
import { createImageLoader } from './images/image-loader';
import { createDownloadService } from './downloads/download-service';
import { recoverDownloads } from './downloads/recover';
import { createSourceLookup } from './downloads/source-lookup';
import { createStorageService } from './storage/storage-service';
import { createChapterService } from './manga/chapter-service';
import { createMangaService } from './manga/manga-service';
import { trackRefreshes } from './updates/refresh-tracker';
import { createUpdateService } from './updates/update-service';
import type { JvmStatus, Ports } from './ports';
import { createSettingsService } from './settings/settings-service';
import { createRepoManager } from './sources/repo-manager';
import { createSourceInstaller, recoverInstalls, type InstallerOptions } from './sources/installer';
import { createCallRegistry } from './sources/call-registry';
import { createGateway } from './net/gateway';
import { createInvoker } from './sources/invoker';
import { createHostPolicy } from './sources/host-policy';
import { createJvmBridge } from './sources/jvm-bridge';
import { createJvmCallGate } from './sources/jvm-gate';
import { createJvmLoader } from './sources/jvm-loader';
import { createJvmRunner } from './sources/jvm-runner';
import { createSourcePreferences, createStoredPreferences } from './sources/preferences';
import { createUpdateChecker } from './sources/update-checker';

export type { Core } from './core-api';

export type CoreOptions = InstallerOptions & {
  migrations?: readonly Migration[];
  /** Sandbox runner used for source calls; absent in tests that never call a source. */
  runner?: Runner;
  /** Source calls running at once across all sources (default 4); the host app may lower it, for example on iOS. */
  maxConcurrentCalls?: number;
  /** Android packages are loaded into the JVM again when it forgot them (default true). Tests that seed packages without a stored APK turn it off. */
  reloadPackages?: boolean;
  /** Size cap of the image cache in bytes (default 500 MB). Library covers are pinned and may exceed it. */
  imageCacheBytes?: number;
};

/** Opens core on the given ports: turns on foreign keys, runs migrations. Nothing is seeded. */
export async function createCore(ports: Ports, options: CoreOptions = {}): Promise<Core> {
  await ports.db.exec('PRAGMA foreign_keys = ON');
  await runMigrations(ports.db, ports.clock, options.migrations ?? MIGRATIONS);
  await recoverInstalls(ports);
  await recoverDownloads({ db: ports.db, files: ports.files });
  // Services not built yet come from the stub and throw NotImplementedError until their task replaces them.
  const settings = createSettingsService(ports);
  const repos = createRepoManager(ports);
  const calls = createCallRegistry();
  // Android extensions: only on a device with a JVM adapter. The bridge answers the JVM's network requests through the same gateway.
  const gateway = createGateway(ports);
  const hostPolicy = createHostPolicy(ports);
  const jvmLoader = ports.jvm && options.reloadPackages !== false ? createJvmLoader(ports) : undefined;
  const jvmGate = ports.jvm ? createJvmCallGate() : undefined;
  const jvmBridge = ports.jvm ? createJvmBridge(ports, { gateway, policy: hostPolicy }) : undefined;
  jvmBridge?.attach();
  const invoker = createInvoker(ports, { calls, gateway, ...(ports.jvm && jvmBridge ? { jvmRunner: createJvmRunner(ports.jvm, { heapLimitMb: hostPolicy.jvmHeapLimitMb, sleep: (ms, signal) => ports.clock.sleep(ms, signal), ...(jvmLoader ? { loader: jvmLoader } : {}), ...(jvmGate ? { gate: jvmGate } : {}) }), jvmBridge, jvmPrefs: { launchKey: async () => (await (ports.jvm as NonNullable<typeof ports.jvm>).status()).launchId ?? 'app-run', values: createStoredPreferences(ports) } } : {}), ...(options.runner ? { runner: options.runner } : {}), ...(options.maxConcurrentCalls ? { maxConcurrentCalls: options.maxConcurrentCalls } : {}) });
  const images = createImageLoader(ports, { ...(ports.jvm && jvmBridge ? { jvm: ports.jvm, jvmBridge, ...(jvmLoader ? { jvmLoader } : {}), ...(jvmGate ? { jvmGate } : {}) } : {}), ...(options.runner || ports.jvm ? { invoke: invoker.invoke } : {}), ...(options.imageCacheBytes ? { maxBytes: options.imageCacheBytes } : {}) });
  const sources = {
    ...createSourceInstaller(ports, {
      ...options,
      // How many series of the library come from a package: core refuses to uninstall it while there are any.
      libraryRowCount:
        options.libraryRowCount ??
        (async (pkgRowId) => Number((await ports.db.query<{ n: number }>('SELECT COUNT(*) AS n FROM manga m JOIN source s ON s.id = m.source_id WHERE s.source_pkg_id = ? AND m.in_library = 1', [pkgRowId]))[0]?.n ?? 0)),
      onDeactivate: (id) => calls.abort(id), ...(jvmLoader ? { onJvmUnload: (pkg) => jvmLoader.forget(pkg) } : {}) }),
    ...createUpdateChecker(ports, repos),
    ...invoker,
    ...createSourcePreferences(ports, { invoke: invoker.invoke }),
    jvmStatus: (): Promise<JvmStatus> => (ports.jvm ? ports.jvm.status() : Promise.resolve({ state: 'unavailable', detail: 'This device cannot run Android extensions.' })),
    subscribeCallState: (listener: Parameters<NonNullable<typeof jvmBridge>['onCallState']>[0]) => jvmBridge?.onCallState(listener) ?? (() => undefined),
    verifyingSources: async () => jvmBridge?.verifyingSources() ?? [],
    contactedDomains: hostPolicy.contactedDomains,
    approveHost: hostPolicy.approveHost,
    revokeHost: hostPolicy.revokeHost,
    jvmStrictMode: hostPolicy.jvmStrictMode,
    setJvmStrictMode: hostPolicy.setJvmStrictMode,
    jvmHeapLimitMb: hostPolicy.jvmHeapLimitMb,
    setJvmHeapLimitMb: hostPolicy.setJvmHeapLimitMb,
  };
  const library = createLibraryService(ports, { settings, images });
  const tracked = trackRefreshes(createMangaService(ports, { sources: invoker }));
  // The chapter service tells the download queue which chapters became read; the queue needs the chapter service for page lists.
  const late: { queue?: ReturnType<typeof createDownloadService> } = {};
  const chapters = createChapterService(ports, { settings, invoke: invoker.invoke, hooks: { afterRead: (ids) => late.queue?.afterRead(ids) ?? Promise.resolve() } });
  const downloadQueue = (late.queue = createDownloadService({ ports, db: ports.db, images, chapters, settings, sources: createSourceLookup(ports.db) }));
  return createStubCore({
    repos,
    sources,
    library,
    browse: createBrowseService(ports, { sources, library, settings }),
    images,
    categories: createCategoryService(ports),
    history: createHistoryService(ports, { settings }),
    chapters,
    downloads: downloadQueue,
    storage: createStorageService(ports, { images, settings, downloads: downloadQueue, applyAtStart: !options.imageCacheBytes }),
    manga: tracked.manga,
    updates: createUpdateService(ports, { settings, manga: tracked.manga, isRefreshing: tracked.isRefreshing }),
    settings,
    backup: createBackupService(ports),
  });
}
