import { describe, expect, it, vi } from 'vitest';
import { createCore } from '../core';
import { createImageLoader } from '../images/image-loader';
import { createSettingsService } from '../settings/settings-service';
import { createFakePorts } from '../testing/fakes';
import { createStorageService } from './storage-service';

const KEY = 'a'.repeat(64);

async function setup(opts: { recover?: () => Promise<{ removedFiles: number; fixedRows: number }>; deleteAll?: () => Promise<void> } = {}) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const { db, files } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (1,1,'p',1,1,?,'safe','[]','[]',?,5)", ['c'.repeat(64), KEY]);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
  await db.exec("INSERT INTO manga(id,source_id,remote_key,title,in_library) VALUES (1,1,'a','A',1)");
  for (let i = 1; i <= 4; i++) await db.exec('INSERT INTO chapter(id,manga_id,remote_key,name,position) VALUES (?,?,?,?,?)', [i, 1, `c${i}`, `Ch ${i}`, i]);

  const images = createImageLoader(ports);
  const settings = createSettingsService(ports);
  const deleteAll = vi.fn(opts.deleteAll ?? (async () => undefined));
  const storage = createStorageService(ports, { images, settings, downloads: { deleteAll }, ...(opts.recover ? { recover: opts.recover } : {}) });

  /** An image in the cache: a row and a file of `size` bytes. */
  const cached = async (key: string, size: number, lastUsed: number, pinned = false) => {
    await db.exec('INSERT INTO image_cache(key,size,mime,last_used,pinned) VALUES (?,?,?,?,?)', [key, size, 'image/png', lastUsed, pinned ? 1 : 0]);
    await files.write(`cache/images/${key}`, new Uint8Array(size));
  };
  const cacheKeys = async () => (await db.query<{ key: string }>('SELECT key FROM image_cache ORDER BY key')).map((r) => r.key);
  const download = async (chapterId: number, bytes: number, state = 'done') => {
    await db.exec('INSERT INTO download(chapter_id,state,page_count,bytes,queued_at) VALUES (?,?,?,?,1)', [chapterId, state, 2, bytes]);
    await files.write(`downloads/1/${chapterId}/0001.png`, new Uint8Array(bytes));
  };
  /** A finished chapter as the queue leaves it: row, page rows, files, and `downloaded` set. */
  const finished = async (chapterId: number, pages = 2, bytes = 100) => {
    await db.exec("INSERT INTO download(chapter_id,state,page_count,bytes,queued_at) VALUES (?,'done',?,?,1)", [chapterId, pages, bytes * pages]);
    const [{ id }] = await db.query<{ id: number }>('SELECT id FROM download WHERE chapter_id = ?', [chapterId]) as [{ id: number }];
    for (let i = 1; i <= pages; i++) {
      const file = `${String(i).padStart(4, '0')}.png`;
      await db.exec('INSERT INTO download_page(download_id,idx,file,mime,bytes) VALUES (?,?,?,?,?)', [id, i, file, 'image/png', bytes]);
      await files.write(`downloads/1/${chapterId}/${file}`, new Uint8Array(bytes));
    }
    await db.exec('UPDATE chapter SET downloaded = 1 WHERE id = ?', [chapterId]);
  };
  return { core, ports, db, files, images, settings, storage, deleteAll, cached, cacheKeys, download, finished };
}

describe('StorageService.usage', () => {
  it('sums downloads, image cache and database and reports free space', async () => {
    const t = await setup();
    await t.download(1, 1000);
    await t.download(2, 2500);
    await t.download(3, 777, 'failed'); // the bytes column is what the row holds on disk, whatever its state
    await t.cached('i1', 300, 1);
    await t.cached('i2', 200, 2);
    const u = await t.storage.usage();
    expect(u.downloads).toBe(1000 + 2500 + 777);
    expect(u.imageCache).toBe(500);
    expect(u.database).toBeGreaterThan(0);
    expect(u.free).toBe(await t.files.freeBytes());
  });

  it('is all zeros but the database and free space on an empty app', async () => {
    const t = await setup();
    const u = await t.storage.usage();
    expect(u).toMatchObject({ downloads: 0, imageCache: 0 });
    expect(u.database).toBeGreaterThan(0);
    expect(u.free).toBeGreaterThan(0);
  });

  it('database is page_count times page_size', async () => {
    const t = await setup();
    const [{ pages = 0, size = 0 } = {}] = await t.db.query<{ pages: number; size: number }>('SELECT (SELECT page_count FROM pragma_page_count) AS pages, (SELECT page_size FROM pragma_page_size) AS size');
    expect((await t.storage.usage()).database).toBe(pages * size);
  });
});

describe('StorageService.clearImageCache', () => {
  it('keeps pinned covers and removes the rest, rows and files', async () => {
    const t = await setup();
    await t.cached('cover', 100, 1, true);
    await t.cached('page1', 200, 2);
    await t.cached('page2', 300, 3);
    await t.storage.clearImageCache();
    expect(await t.cacheKeys()).toEqual(['cover']);
    expect(await t.files.stat('cache/images/cover')).not.toBeNull();
    expect(await t.files.stat('cache/images/page1')).toBeNull();
    expect(await t.files.stat('cache/images/page2')).toBeNull();
    expect((await t.storage.usage()).imageCache).toBe(100);
  });

  it('does not touch downloads: downloaded chapters keep their files and rows', async () => {
    const t = await setup();
    await t.download(1, 500);
    await t.cached('page1', 200, 1);
    await t.storage.clearImageCache();
    expect(await t.files.stat('downloads/1/1/0001.png')).not.toBeNull();
    expect(await t.db.query('SELECT chapter_id FROM download')).toHaveLength(1);
  });

  it('the plain ImageService.clear still removes everything, pinned included', async () => {
    const t = await setup();
    await t.cached('cover', 100, 1, true);
    await t.images.clear();
    expect(await t.cacheKeys()).toEqual([]);
  });
});

describe('image cache cap', () => {
  it('lowering the cap evicts the least recently used unpinned images at once', async () => {
    const t = await setup();
    await t.cached('old', 100, 1);
    await t.cached('mid', 100, 2);
    await t.cached('new', 100, 3);
    await t.cached('cover', 100, 0, true);
    await t.images.setMaxBytes(250);
    expect(await t.cacheKeys()).toEqual(['cover', 'new']);
    expect(await t.files.stat('cache/images/old')).toBeNull();
    expect(await t.files.stat('cache/images/mid')).toBeNull();
    expect(await t.files.stat('cache/images/cover')).not.toBeNull();
  });

  it('pinned images may keep the cache over the cap', async () => {
    const t = await setup();
    await t.cached('cover1', 400, 1, true);
    await t.cached('page', 100, 2);
    await t.images.setMaxBytes(50);
    expect(await t.cacheKeys()).toEqual(['cover1']);
  });

  it('rejects a cap that is not a positive whole number', async () => {
    const t = await setup();
    for (const bad of [0, -5, 1.5, Number.NaN]) await expect(t.images.setMaxBytes(bad)).rejects.toThrow(/cap/);
  });

  it('changing the imageCacheCapBytes setting applies the new cap at once', async () => {
    const t = await setup();
    await t.cached('old', 100, 1);
    await t.cached('new', 100, 2);
    await t.settings.set('imageCacheCapBytes', 150);
    await new Promise((r) => setTimeout(r, 20));
    expect(await t.cacheKeys()).toEqual(['new']);
  });

  it('a stored cap is applied when the service starts', async () => {
    const t = await setup();
    await t.settings.set('imageCacheCapBytes', 150);
    await t.cached('old', 100, 1);
    await t.cached('new', 100, 2);
    const fresh = createImageLoader(t.ports); // a new app start: a loader that still has the default cap
    const again = createStorageService(t.ports, { images: fresh, settings: t.settings, downloads: { deleteAll: async () => undefined } });
    await again.ready;
    expect(await t.cacheKeys()).toEqual(['new']);
  });
});

describe('download cap, deleteAll, reconcile', () => {
  it('lowering the download cap deletes nothing', async () => {
    const t = await setup();
    await t.download(1, 1000);
    await t.settings.set('downloadCapBytes', 10);
    await new Promise((r) => setTimeout(r, 20));
    expect(await t.db.query('SELECT chapter_id FROM download')).toHaveLength(1);
    expect(await t.files.stat('downloads/1/1/0001.png')).not.toBeNull();
    expect(t.deleteAll).not.toHaveBeenCalled();
  });

  it('deleteAllDownloads is DownloadService.deleteAll', async () => {
    const t = await setup();
    await t.storage.deleteAllDownloads();
    expect(t.deleteAll).toHaveBeenCalledTimes(1);
  });

  it('reconcile is the download recovery and returns its counts', async () => {
    const recover = vi.fn(async () => ({ removedFiles: 2, fixedRows: 1 }));
    const t = await setup({ recover });
    expect(await t.storage.reconcile()).toEqual({ removedFiles: 2, fixedRows: 1 });
    expect(recover).toHaveBeenCalledTimes(1);
  });
});

describe('DownloadService.estimate', () => {
  async function core() {
    const t = await setup();
    const c = await createCore(t.ports);
    return { ...t, c };
  }

  it('is null when nothing has been downloaded yet', async () => {
    const t = await core();
    expect(await t.c.downloads.estimate([1, 2])).toEqual({ bytes: null });
  });

  it('is the average bytes per downloaded chapter times the count', async () => {
    const t = await core();
    await t.download(1, 1000);
    await t.download(2, 3000);
    expect(await t.c.downloads.estimate([3, 4, 5])).toEqual({ bytes: 6000 });
  });

  it('ignores failed and queued rows in the average and counts each chapter id once', async () => {
    const t = await core();
    await t.download(1, 1000);
    await t.download(2, 90_000, 'failed');
    expect(await t.c.downloads.estimate([3, 3, 4])).toEqual({ bytes: 2000 });
  });

  it('an empty selection is zero bytes once there is history', async () => {
    const t = await core();
    await t.download(1, 1000);
    expect(await t.c.downloads.estimate([])).toEqual({ bytes: 0 });
  });
});

describe('integration with the download queue (T4.2, T4.3)', () => {
  it('reconcile removes an orphan directory and stray files, fixes a row with a missing file, and leaves a running chapter alone', async () => {
    const t = await setup();
    await t.finished(1);
    await t.finished(2);
    await t.files.remove('downloads/1/2/0002.png'); // a finished chapter that lost a page
    await t.files.write('downloads/1/77/0001.png', new Uint8Array(5)); // a directory no row owns
    await t.files.write('downloads/1/1/9999.png', new Uint8Array(5)); // a page file no row refers to
    await t.db.exec("INSERT INTO download(chapter_id,state,page_count,bytes,queued_at) VALUES (3,'running',4,0,1)");
    await t.files.write('downloads/1/3/0001.png.partial', new Uint8Array(5)); // the running chapter's temp file

    const fixed = await t.core.storage.reconcile();
    expect(fixed).toEqual({ removedFiles: 2, fixedRows: 1 });

    expect(await t.files.stat('downloads/1/77')).toBeNull();
    expect(await t.files.stat('downloads/1/1/9999.png')).toBeNull();
    expect(await t.files.stat('downloads/1/1/0001.png')).not.toBeNull(); // the intact chapter is untouched
    const rows = await t.db.query<{ chapter_id: number; state: string; error: string | null }>('SELECT chapter_id, state, error FROM download ORDER BY chapter_id');
    expect(rows.map((r) => [r.chapter_id, r.state])).toEqual([[1, 'done'], [2, 'failed'], [3, 'running']]); // the running chapter is not flipped back to queued
    expect(rows[1]?.error).toBeTruthy();
    expect(await t.files.stat('downloads/1/3/0001.png.partial')).not.toBeNull();
    const downloaded = await t.db.query<{ id: number; downloaded: number }>('SELECT id, downloaded FROM chapter WHERE id IN (1,2) ORDER BY id');
    expect(downloaded).toEqual([{ id: 1, downloaded: 1 }, { id: 2, downloaded: 0 }]);

    expect(await t.core.storage.reconcile()).toEqual({ removedFiles: 0, fixedRows: 0 }); // idempotent
  });

  it('deleteAllDownloads leaves zero rows, zero files and downloaded 0 everywhere', async () => {
    const t = await setup();
    await t.finished(1);
    await t.finished(2);
    await t.db.exec("INSERT INTO download(chapter_id,state,page_count,bytes,queued_at) VALUES (3,'queued',NULL,0,1)");
    await t.files.write('downloads/1/55/0001.png', new Uint8Array(5)); // an orphan directory goes too
    await t.db.exec('UPDATE chapter SET downloaded = 1 WHERE id = 4'); // a stale flag with no download behind it

    await t.core.storage.deleteAllDownloads();

    expect(await t.db.query('SELECT id FROM download')).toEqual([]);
    expect(await t.db.query('SELECT download_id FROM download_page')).toEqual([]);
    expect(await t.files.stat('downloads')).toBeNull();
    expect(await t.db.query('SELECT id FROM chapter WHERE downloaded = 1')).toEqual([]);
    expect((await t.core.storage.usage()).downloads).toBe(0);
    expect(await t.db.query('SELECT id FROM chapter')).toHaveLength(4); // chapters and series are untouched
  });
});
