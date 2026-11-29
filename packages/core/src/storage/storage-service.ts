import type { DownloadService, SettingsService, StorageService } from '../core-api';
import { recoverDownloads } from '../downloads/recover';
import type { ImageLoader } from '../images/image-loader';
import type { Ports } from '../ports';

export type StorageDeps = {
  images: Pick<ImageLoader, 'usage' | 'clear' | 'setMaxBytes'>;
  settings: Pick<SettingsService, 'get' | 'subscribe'>;
  downloads: Pick<DownloadService, 'deleteAll'>;
  /** Replaces the download recovery (tests). Default: `recoverDownloads`, leaving alone every chapter whose row says `running`. */
  recover?: () => Promise<{ removedFiles: number; fixedRows: number }>;
  /** Apply the stored image cache cap when the service starts (default true). A host that sets its own cap turns this off. */
  applyAtStart?: boolean;
};

/**
 * What Ostrel stores and how to shrink it. The image cache cap follows its setting (applied at start-up and on every
 * change, evicting at once); the download cap only ever blocks the queue and never deletes anything.
 */
export function createStorageService(ports: Pick<Ports, 'db' | 'files'>, deps: StorageDeps): StorageService & { ready: Promise<void> } {
  const { db, files } = ports;

  const applyCap = async (bytes: number): Promise<void> => {
    try {
      await deps.images.setMaxBytes(bytes);
    } catch {
      // an invalid stored cap is ignored here; the settings service already falls back to the default for those
    }
  };
  const ready = deps.applyAtStart === false ? Promise.resolve() : deps.settings.get('imageCacheCapBytes').then(applyCap, () => undefined);
  deps.settings.subscribe('imageCacheCapBytes', (bytes) => void applyCap(bytes));

  return {
    ready,

    async usage() {
      const [dl] = await db.query<{ bytes: number }>('SELECT COALESCE(SUM(bytes), 0) AS bytes FROM download');
      const [dbSize] = await db.query<{ bytes: number }>('SELECT (SELECT page_count FROM pragma_page_count) * (SELECT page_size FROM pragma_page_size) AS bytes');
      return { downloads: dl?.bytes ?? 0, imageCache: (await deps.images.usage()).bytes, database: dbSize?.bytes ?? 0, free: await files.freeBytes() };
    },

    clearImageCache: () => deps.images.clear({ keepPinned: true }),

    deleteAllDownloads: () => deps.downloads.deleteAll(),

    async reconcile() {
      if (deps.recover) return deps.recover();
      // A chapter the queue is downloading right now has a `running` row: it is left alone, so reconcile can run while the
      // queue works and never flips a running chapter back to queued or deletes its temp files.
      const running = await db.query<{ chapter_id: number }>("SELECT chapter_id FROM download WHERE state = 'running'");
      return recoverDownloads({ db, files }, { active: new Set(running.map((r) => r.chapter_id)) });
    },
  };
}
