import type { Runner } from '@ostrel/source-runtime';
import { runMigrations, type Migration } from './db/migrate';
import { MIGRATIONS } from './db/migrations';
import { createStubCore, type Core } from './core-api';
import { createBrowseService } from './browse/browse-service';
import { createCategoryService } from './library/categories';
import { createHistoryService } from './history/history-service';
import { createLibraryService } from './library/library-service';
import { createChapterService } from './manga/chapter-service';
import type { Ports } from './ports';
import { createSettingsService } from './settings/settings-service';
import { createRepoManager } from './sources/repo-manager';
import { createSourceInstaller, recoverInstalls, type InstallerOptions } from './sources/installer';
import { createInvoker } from './sources/invoker';
import { createUpdateChecker } from './sources/update-checker';

export type { Core } from './core-api';

export type CoreOptions = InstallerOptions & {
  migrations?: readonly Migration[];
  /** Sandbox runner used for source calls; absent in tests that never call a source. */
  runner?: Runner;
  /** Source calls running at once across all sources (default 4); the host app may lower it, for example on iOS. */
  maxConcurrentCalls?: number;
};

/** Opens core on the given ports: turns on foreign keys, runs migrations. Nothing is seeded. */
export async function createCore(ports: Ports, options: CoreOptions = {}): Promise<Core> {
  await ports.db.exec('PRAGMA foreign_keys = ON');
  await runMigrations(ports.db, ports.clock, options.migrations ?? MIGRATIONS);
  await recoverInstalls(ports);
  // Services not built yet come from the stub and throw NotImplementedError until their task replaces them.
  const settings = createSettingsService(ports);
  const repos = createRepoManager(ports);
  const installer = createSourceInstaller(ports, options);
  const sources = {
    ...installer,
    ...createUpdateChecker(ports, repos),
    ...createInvoker(ports, { ...(options.runner ? { runner: options.runner } : {}), ...(options.maxConcurrentCalls ? { maxConcurrentCalls: options.maxConcurrentCalls } : {}) }),
  };
  const library = createLibraryService(ports, { settings });
  return createStubCore({
    repos,
    sources,
    library,
    browse: createBrowseService(ports, { sources, library }),
    categories: createCategoryService(ports),
    history: createHistoryService(ports, { settings }),
    chapters: createChapterService(ports, { settings }),
    settings,
  });
}
