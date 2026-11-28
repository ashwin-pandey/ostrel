import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { CORE_API_SURFACE, createStubCore, type AvailablePackage, type InstallPlan, type Manga, type SourceMethod } from './core-api';
import { FileNotFoundError } from './ports';
import { createFakePorts } from './testing/fakes';

describe('API additions from the Komikku comparison', () => {
  it('can open a series or chapter in the browser, so core exposes their urls', () => {
    expect(CORE_API_SURFACE.manga).toContain('url');
    expect(CORE_API_SURFACE.chapters).toContain('url');
    expect(() => createStubCore().manga.url(1)).toThrow('core.manga.url');
    expect(() => createStubCore().chapters.url(1)).toThrow('core.chapters.url');
  });
  it('library titles carry an update strategy; sources can be invoked for image urls and browser urls', () => {
    const strategy: Pick<Manga, 'updateStrategy'> = { updateStrategy: 'once' };
    const methods: SourceMethod[] = ['getImageUrl', 'getMangaUrl', 'getChapterUrl'];
    expect(strategy.updateStrategy).toBe('once');
    expect(methods).toHaveLength(3);
  });
  it('an install plan names the extra package host when the package comes from one', () => {
    const plan: Pick<InstallPlan, 'extraHost'> = { extraHost: 'downloads.example.invalid' };
    expect(plan.extraHost).toBe('downloads.example.invalid');
    const none: Pick<InstallPlan, 'extraHost'> = { extraHost: null };
    expect(none.extraHost).toBeNull();
  });
});

describe('AvailablePackage.pkgRowId (the install screen acts on installed packages by row id)', () => {
  it('is a number for an installed or updatable package and null for an available one', () => {
    const base: Omit<AvailablePackage, 'state' | 'installedVersion' | 'pkgRowId'> = { pkgId: 'com.example.s', name: 'S', version: 1, contentType: 'manga', contentWarning: 'safe', domains: [], sources: [], icon: null };
    const installed: AvailablePackage = { ...base, state: 'installed', installedVersion: 1, pkgRowId: 4 };
    const available: AvailablePackage = { ...base, state: 'available', installedVersion: null, pkgRowId: null };
    expect(installed.pkgRowId).toBe(4);
    expect(available.pkgRowId).toBeNull();
  });
});

describe('migration 0002', () => {
  it('adds repo.key_changed (default 0) and source_pkg.content_type (default manga, never anime)', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
    expect(await ports.db.query('SELECT key_changed FROM repo')).toEqual([{ key_changed: 0 }]);
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key) VALUES (1,'com.example.s',1,1,?,'safe','[]','[]',?)", ['b'.repeat(64), 'a'.repeat(64)]);
    expect(await ports.db.query('SELECT content_type FROM source_pkg')).toEqual([{ content_type: 'manga' }]);
    await expect(ports.db.exec("UPDATE source_pkg SET content_type = 'anime' WHERE id = 1")).rejects.toThrow();
    await ports.db.exec("UPDATE source_pkg SET content_type = 'novel' WHERE id = 1");
  });
  it('maps both columns onto Repo and SourcePkg', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at,key_changed) VALUES (1,?,?,?,1,1,1)', ['https://r.example.invalid/x', 'R', 'a'.repeat(64)]);
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,content_type,domains_json,perms_json,signing_key) VALUES (1,'com.example.n',1,1,?,'safe','novel','[]','[]',?)", ['b'.repeat(64), 'a'.repeat(64)]);
    expect((await core.repos.list())[0]?.keyChanged).toBe(true);
    expect((await core.sources.list())[0]?.contentType).toBe('novel');
  });
});

describe('CoreOptions.runner', () => {
  it('createCore accepts a sandbox runner to use for source calls', async () => {
    const runner = { call: async () => null, dispose: () => undefined };
    const core = await createCore(createFakePorts(), { runner });
    expect(await core.repos.list()).toEqual([]);
  });
});

describe('FilePort.readHead', () => {
  it('returns the first bytes of a file, or all of a shorter file', async () => {
    const { files } = createFakePorts();
    await files.write('img.bin', Uint8Array.from([1, 2, 3, 4, 5, 6]));
    expect(await files.readHead('img.bin', 4)).toEqual(Uint8Array.from([1, 2, 3, 4]));
    expect(await files.readHead('img.bin', 100)).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6]));
  });
  it('throws FileNotFoundError for a missing file and rejects a non-positive length', async () => {
    const { files } = createFakePorts();
    await expect(files.readHead('missing', 4)).rejects.toBeInstanceOf(FileNotFoundError);
    await files.write('x', Uint8Array.from([1]));
    await expect(files.readHead('x', 0)).rejects.toThrow();
  });
});
