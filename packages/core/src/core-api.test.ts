import { describe, expect, it } from 'vitest';
import { createCore } from './core';
import { CORE_API_SURFACE, NotImplementedError, createStubCore, type Core } from './core-api';
import { createFakePorts } from './testing/fakes';

describe('frozen Core API surface', () => {
  it('lists exactly the namespaces and methods agreed in T0.6 (changing this needs an interface-change commit)', () => {
    expect(CORE_API_SURFACE).toEqual({
      repos: ['list', 'preview', 'add', 'refresh', 'remove'],
      sources: ['list', 'listSources', 'available', 'planInstall', 'install', 'checkUpdates', 'planUpdate', 'applyUpdate', 'setEnabled', 'setPinned', 'revoke', 'revokeAll', 'uninstall', 'health', 'invoke', 'getMangaUpdate'],
      browse: ['popular', 'latest', 'search', 'filters', 'globalSearch'],
      library: ['upsertFromSource', 'setInLibrary', 'list'],
      categories: ['list', 'create', 'rename', 'reorder', 'setHidden', 'remove'],
      manga: ['get', 'refresh', 'setReadingMode'],
      chapters: ['pages', 'setRead', 'setBookmark', 'saveProgress'],
      history: ['record', 'list', 'remove', 'clear'],
      images: ['load', 'prefetch', 'clear', 'usage'],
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
    expect(() => core.history.clear()).toThrow(NotImplementedError);
  });
});
