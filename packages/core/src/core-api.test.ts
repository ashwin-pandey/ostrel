import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { CORE_API_SURFACE, NotImplementedError, createStubCore, type Core, type LibraryQuery, type Manga, type SettingsMap } from './core-api';
import { createFakePorts } from './testing/fakes';

describe('frozen Core API surface', () => {
  it('lists exactly the namespaces and methods agreed in T0.6 (changing this needs an interface-change commit)', () => {
    expect(CORE_API_SURFACE).toEqual({
      repos: ['list', 'preview', 'add', 'refresh', 'remove'],
      sources: ['list', 'listSources', 'available', 'planInstall', 'install', 'checkUpdates', 'planUpdate', 'applyUpdate', 'setEnabled', 'setPinned', 'revoke', 'revokeAll', 'uninstall', 'health', 'invoke', 'getMangaUpdate'],
      browse: ['popular', 'latest', 'search', 'filters', 'globalSearch'],
      library: ['upsertFromSource', 'setInLibrary', 'list'],
      categories: ['list', 'create', 'rename', 'reorder', 'setHidden', 'remove'],
      manga: ['get', 'refresh', 'setReadingMode', 'url'],
      chapters: ['pages', 'novelContent', 'setRead', 'setBookmark', 'saveProgress', 'url'],
      history: ['record', 'list', 'remove', 'clear'],
      images: ['load', 'prefetch', 'pin', 'clear', 'usage'],
      settings: ['get', 'set', 'subscribe'],
      backup: ['export', 'restore'],
    });
  });
});

describe('createStubCore', () => {
  it('has every namespace and method, and unimplemented ones throw NotImplementedError naming the path', () => {
    const core: Core = createStubCore();
    for (const [ns, methods] of Object.entries(CORE_API_SURFACE)) {
      const namespace = (core as unknown as Record<string, Record<string, () => unknown>>)[ns];
      expect(namespace, ns).toBeDefined();
      for (const m of methods) {
        expect(() => namespace?.[m]?.(), `${ns}.${m}`).toThrow(NotImplementedError);
      }
    }
    expect(() => core.library.list({ filters: {}, sort: 'alpha', direction: 'asc' })).toThrow('core.library.list');
  });

  it('lets a test override only the methods it needs', async () => {
    const core = createStubCore({ repos: { list: async () => [] } });
    expect(await core.repos.list()).toEqual([]);
    expect(() => core.repos.remove(1)).toThrow(NotImplementedError);
  });
});

describe('createCore returns the full Core shape', () => {
  it('implements repos.list and sources.list now, and the rest throws NotImplementedError until implemented', async () => {
    const core: Core = await createCore(createFakePorts());
    expect(await core.repos.list()).toEqual([]);
    expect(await core.sources.list()).toEqual([]);
    expect(() => core.browse.popular(1, 1)).toThrow(NotImplementedError); // T3.2 (BrowseService) is not built yet; swap for another stub when it lands
  });
});

describe('novel support in the frozen API (compile-time and runtime shape)', () => {
  it('library queries can filter by content type and titles carry one', () => {
    const q: LibraryQuery = { filters: {}, sort: 'alpha', direction: 'asc', contentType: 'novel' };
    expect(q.contentType).toBe('novel');
    const title: Pick<Manga, 'contentType'> = { contentType: 'manga' };
    expect(title.contentType).toBe('manga');
  });
  it('the stub throws for the new novelContent method too', () => {
    expect(() => createStubCore().chapters.novelContent(1)).toThrow('core.chapters.novelContent');
  });
  it('settings have novel reader defaults', () => {
    const d: SettingsMap['novelReaderDefaults'] = { fontSize: 18, lineHeight: 1.6, fontFamily: 'serif', theme: 'sepia', margin: 16, align: 'left' };
    expect(d.theme).toBe('sepia');
  });
});
