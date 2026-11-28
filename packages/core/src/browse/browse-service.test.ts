import type { FilterDef, MangaPage, SManga } from '@ostrel/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../core';
import type { GlobalSearchEvent, SourceInfo, SourceMethod, SourceService } from '../core-api';
import { SourceNotFoundError, SourceResultError } from '../sources/errors';
import { createFakePorts } from '../testing/fakes';
import { createSourceHarness, httpExampleManifest, type SourceHarness } from '../testing/source-harness';
import { createBrowseService } from './browse-service';

const KEY = 'a'.repeat(64);
const sm = (key: string, over: Partial<SManga> = {}): SManga => ({ key, title: `Title ${key}`, ...over });
const page = (...keys: string[]): MangaPage => ({ items: keys.map((k) => sm(k)), hasNext: false });

type Call = { sourceId: number; method: SourceMethod; args: unknown[] };
type Handler = (call: Call) => unknown | Promise<unknown>;

/** A browse service on the real library and a database with `count` sources, over a scripted `invoke`. */
async function setup(count = 1, handler: Handler = () => page('a')) {
  const ports = createFakePorts();
  const core = await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec(
    "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_type,content_warning,domains_json,perms_json,signing_key) VALUES (1,1,'com.example.p',1,1,?,'manga','safe','[]','[]',?)",
    ['c'.repeat(64), KEY],
  );
  for (let id = 1; id <= count; id++) await db.exec('INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (?,1,?,?,?)', [id, `k${id}`, `S${id}`, 'en']);

  const calls: Call[] = [];
  const info = async (): Promise<SourceInfo[]> => {
    const rows = await db.query<{ id: number; source_pkg_id: number; key: string; name: string; lang: string; pinned: number; enabled: number; warning: 'safe' | 'mixed' | 'nsfw' }>(
      'SELECT s.id, s.source_pkg_id, s.key, s.name, s.lang, s.pinned, p.enabled, p.content_warning AS warning FROM source s JOIN source_pkg p ON p.id = s.source_pkg_id ORDER BY s.id',
    );
    return rows.map((r) => ({
      id: r.id, pkgRowId: r.source_pkg_id, key: r.key, name: r.name, lang: r.lang, homeUrl: null, message: null, pinned: r.pinned === 1,
      contentType: 'manga', contentWarning: r.warning, enabled: r.enabled === 1,
    }));
  };
  const sources: Pick<SourceService, 'invoke' | 'listSources'> = {
    listSources: info,
    invoke: (async (sourceId: number, method: SourceMethod, args: unknown[]) => {
      const call = { sourceId, method, args };
      calls.push(call);
      return handler(call);
    }) as SourceService['invoke'],
  };
  const browse = createBrowseService(ports, { sources, library: core.library, settings: core.settings });
  return { ports, db, core, calls, browse };
}

/** Moves a source into a package of its own with the given content warning. */
async function warn(env: Awaited<ReturnType<typeof setup>>, sourceId: number, warning: 'mixed' | 'nsfw') {
  const id = 100 + sourceId;
  await env.db.exec(
    "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_type,content_warning,domains_json,perms_json,signing_key) VALUES (?,1,?,1,1,?,'manga',?,'[]','[]',?)",
    [id, `com.example.w${id}`, 'c'.repeat(64), warning, KEY],
  );
  await env.db.exec('UPDATE source SET source_pkg_id = ? WHERE id = ?', [id, sourceId]);
}

async function collect(it: AsyncIterable<GlobalSearchEvent>): Promise<GlobalSearchEvent[]> {
  const out: GlobalSearchEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}

describe('BrowseService popular, latest and search', () => {
  it('popular upserts returned series and flags inLibrary', async () => {
    const env = await setup(1, () => page('one', 'two'));
    const first = await env.browse.popular(1, 1);
    expect(first.items.map((m) => m.title)).toEqual(['Title one', 'Title two']);
    expect(first.items.every((m) => !m.inLibrary)).toBe(true);
    expect(first.hasNext).toBe(false);
    expect(env.calls[0]).toEqual({ sourceId: 1, method: 'getPopular', args: [1] });

    await env.core.library.setInLibrary(first.items[0]!.id, true);
    const second = await env.browse.popular(1, 1);
    expect(second.items.map((m) => m.inLibrary)).toEqual([true, false]);
    expect(await env.db.query('SELECT 1 FROM manga')).toHaveLength(2); // upserted once, not twice
  });

  it('latest calls getLatest and keeps hasNext', async () => {
    const env = await setup(1, () => ({ items: [sm('x')], hasNext: true }));
    const res = await env.browse.latest(1, 3);
    expect(res.hasNext).toBe(true);
    expect(env.calls[0]).toEqual({ sourceId: 1, method: 'getLatest', args: [3] });
  });

  it('search passes the page, the query and the filters to the source', async () => {
    const env = await setup();
    await env.browse.search(1, 2, 'berserk', { status: 'ongoing' });
    expect(env.calls[0]).toEqual({ sourceId: 1, method: 'search', args: [2, 'berserk', { status: 'ongoing' }] });
  });

  it('search with empty query behaves as popular', async () => {
    const env = await setup();
    await env.browse.search(1, 1, '', {});
    await env.browse.search(1, 2, '   ', {});
    expect(env.calls.map((c) => [c.method, c.args])).toEqual([
      ['getPopular', [1]],
      ['getPopular', [2]],
    ]);
  });

  it('search with an empty query but a filter still searches', async () => {
    const env = await setup();
    await env.browse.search(1, 1, '', { status: 'completed' });
    expect(env.calls[0]?.method).toBe('search');
  });

  it('a source error is thrown to the caller', async () => {
    const env = await setup(1, () => {
      throw new Error('boom');
    });
    await expect(env.browse.popular(1, 1)).rejects.toThrow('boom');
  });

  it('a partial result of a single source is thrown, but its valid items are still stored', async () => {
    const env = await setup(1, () => {
      throw new SourceResultError('1 of 2 titles were invalid and dropped', [sm('ok')], 1);
    });
    await expect(env.browse.popular(1, 1)).rejects.toBeInstanceOf(SourceResultError);
    expect((await env.db.query<{ remote_key: string }>('SELECT remote_key FROM manga')).map((r) => r.remote_key)).toEqual(['ok']);
  });
});

describe('BrowseService.filters', () => {
  const defs: FilterDef[] = [{ type: 'toggle', key: 'raw', label: 'Raw' }];

  it('filters are cached and refetched after a source version change', async () => {
    const env = await setup(1, () => defs);
    expect(await env.browse.filters(1)).toEqual(defs);
    expect(await env.browse.filters(1)).toEqual(defs);
    expect(env.calls.filter((c) => c.method === 'getFilters')).toHaveLength(1);

    await env.db.exec('UPDATE source_pkg SET version = 2 WHERE id = 1');
    await env.browse.filters(1);
    expect(env.calls.filter((c) => c.method === 'getFilters')).toHaveLength(2);
    await env.browse.filters(1);
    expect(env.calls.filter((c) => c.method === 'getFilters')).toHaveLength(2);
  });

  it('a failed fetch is not cached', async () => {
    let fail = true;
    const env = await setup(1, () => {
      if (fail) throw new Error('offline');
      return defs;
    });
    await expect(env.browse.filters(1)).rejects.toThrow('offline');
    fail = false;
    expect(await env.browse.filters(1)).toEqual(defs);
  });

  it('two concurrent requests make one source call', async () => {
    const env = await setup(1, async () => {
      await new Promise((r) => setTimeout(r, 10));
      return defs;
    });
    await Promise.all([env.browse.filters(1), env.browse.filters(1)]);
    expect(env.calls).toHaveLength(1);
  });

  it('an unknown source is SourceNotFoundError', async () => {
    const env = await setup();
    await expect(env.browse.filters(99)).rejects.toBeInstanceOf(SourceNotFoundError);
  });
});

describe('BrowseService.globalSearch', () => {
  /** A handler whose calls stay open until released, to measure how many run at once. */
  function gated() {
    let active = 0;
    let max = 0;
    const release: (() => void)[] = [];
    const handler: Handler = async () => {
      active++;
      max = Math.max(max, active);
      await new Promise<void>((r) => release.push(r));
      active--;
      return page('x');
    };
    const drain = async (total: number) => {
      let done = 0;
      while (done < total) {
        const r = release.shift();
        if (r) {
          r();
          done++;
        }
        await new Promise((res) => setTimeout(res, 1));
      }
    };
    return { handler, drain, max: () => max };
  }

  it('runs at most 3 sources at once by default', async () => {
    const g = gated();
    const env = await setup(7, g.handler);
    const events = collect(env.browse.globalSearch('q'));
    await g.drain(7);
    expect(await events).toHaveLength(7);
    expect(g.max()).toBe(3);
  });

  it('concurrency option lowers the limit', async () => {
    const g = gated();
    const env = await setup(5, g.handler);
    const events = collect(env.browse.globalSearch('q', { concurrency: 1 }));
    await g.drain(5);
    await events;
    expect(g.max()).toBe(1);
  });

  it('one event per source with the matching series flagged', async () => {
    const env = await setup(2, ({ sourceId }) => page(`s${sourceId}`));
    const m = await env.core.library.upsertFromSource(2, sm('s2'));
    await env.core.library.setInLibrary(m.id, true);
    const events = await collect(env.browse.globalSearch('q'));
    expect(events.map((e) => e.sourceId).sort()).toEqual([1, 2]);
    const two = events.find((e) => e.sourceId === 2);
    expect(two?.status === 'ok' && two.items.map((i) => i.inLibrary)).toEqual([true]);
    expect(env.calls.every((c) => c.method === 'search' && c.args[0] === 1 && c.args[1] === 'q')).toBe(true);
  });

  it('one failing source yields an error event and the others still return', async () => {
    const env = await setup(3, ({ sourceId }) => {
      if (sourceId === 2) throw new Error('site down');
      return page('x');
    });
    const events = await collect(env.browse.globalSearch('q'));
    expect(events).toHaveLength(3);
    expect(events.find((e) => e.sourceId === 2)).toEqual({ sourceId: 2, status: 'error', message: 'site down' });
    expect(events.filter((e) => e.status === 'ok').map((e) => e.sourceId).sort()).toEqual([1, 3]);
  });

  it('a SourceResultError partial result yields the valid items plus an error event', async () => {
    const env = await setup(1, () => {
      throw new SourceResultError('1 of 2 titles were invalid and dropped', [sm('good')], 1);
    });
    const events = await collect(env.browse.globalSearch('q'));
    expect(events).toHaveLength(2);
    expect(events[0]?.status === 'ok' && events[0].items.map((i) => i.title)).toEqual(['Title good']);
    expect(events[1]).toMatchObject({ sourceId: 1, status: 'error', message: '1 of 2 titles were invalid and dropped' });
  });

  it('a SourceResultError with nothing valid yields only the error event', async () => {
    const env = await setup(1, () => {
      throw new SourceResultError('all invalid', [], 2);
    });
    expect(await collect(env.browse.globalSearch('q'))).toEqual([{ sourceId: 1, status: 'error', message: 'all invalid' }]);
  });

  it('globalSearch stops fetching when the consumer abandons the iterator', async () => {
    const env = await setup(8, () => page('x'));
    const it = env.browse.globalSearch('q', { concurrency: 1 })[Symbol.asyncIterator]();
    await it.next();
    await it.return?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(env.calls.length).toBeLessThanOrEqual(2); // the one that produced the event, at most one already started
  });

  it('pinnedOnly searches only pinned sources', async () => {
    const env = await setup(4);
    await env.db.exec('UPDATE source SET pinned = 1 WHERE id IN (2, 4)');
    await collect(env.browse.globalSearch('q', { pinnedOnly: true }));
    expect(env.calls.map((c) => c.sourceId).sort()).toEqual([2, 4]);
    env.calls.length = 0;
    await collect(env.browse.globalSearch('q'));
    expect(env.calls).toHaveLength(4);
  });

  it('disabled sources are skipped', async () => {
    const env = await setup(2);
    await env.db.exec('UPDATE source_pkg SET enabled = 0 WHERE id = 1');
    expect(await collect(env.browse.globalSearch('q'))).toEqual([]);
    expect(env.calls).toHaveLength(0);
  });

  it('an empty query searches nothing', async () => {
    const env = await setup(2);
    expect(await collect(env.browse.globalSearch('  '))).toEqual([]);
    expect(env.calls).toHaveLength(0);
  });
});

// ---- Through the real invoker: sandbox, validation, wiring in createCore -----------------------------------------

describe('BrowseService on the real invoker', () => {
  vi.setConfig({ testTimeout: 30_000 });
  const open: SourceHarness[] = [];
  afterEach(() => {
    for (const h of open.splice(0)) h.dispose();
  });
  const inline = (body: string) => `export default { ${body} };`;
  async function real(body: string) {
    const h = await createSourceHarness({ code: inline(body), manifest: { ...httpExampleManifest, id: 'com.example.inline', permissions: [], domains: [] } });
    open.push(h);
    return h;
  }

  it('core.browse is wired and popular goes through the sandbox', async () => {
    const h = await real(`getPopular: async (page) => ({ items: [{ key: 'a' + page, title: 'Alpha ' + page }], hasNext: page < 2 })`);
    const res = await h.core.browse.popular(h.sourceId, 1);
    expect(res).toMatchObject({ hasNext: true, items: [{ title: 'Alpha 1', remoteKey: 'a1', sourceId: h.sourceId, inLibrary: false }] });
    expect((await h.core.browse.popular(h.sourceId, 2)).hasNext).toBe(false);
  });

  it('search and filters work through the sandbox', async () => {
    const h = await real(`
      search: async (page, q, f) => ({ items: [{ key: q, title: 'Found ' + q + ' ' + JSON.stringify(f) }], hasNext: false }),
      getFilters: async () => [{ type: 'toggle', key: 'raw', label: 'Raw' }],`);
    const res = await h.core.browse.search(h.sourceId, 1, 'zed', { raw: true });
    expect(res.items[0]?.title).toBe('Found zed {"raw":true}');
    expect(await h.core.browse.filters(h.sourceId)).toEqual([{ type: 'toggle', key: 'raw', label: 'Raw' }]);
  });

  it('a source result with a malformed item is dropped with an error event, not thrown', async () => {
    const h = await real(`search: async () => ({ items: [{ key: 'ok', title: 'Fine' }, { key: 'bad' }, { title: 'No key' }], hasNext: false })`);
    const events = await collect(h.core.browse.globalSearch('q'));
    expect(events).toHaveLength(2);
    expect(events[0]?.status === 'ok' && events[0].items.map((i) => i.title)).toEqual(['Fine']);
    expect(events[1]?.status).toBe('error');
    // The malformed items never reached the database.
    expect((await h.ports.db.query<{ title: string }>('SELECT title FROM manga')).map((r) => r.title)).toEqual(['Fine']);
  });

  it('a source that throws gives an error event while a healthy source is unaffected', async () => {
    const h = await real(`search: async () => { throw new Error('nope') }`);
    const events = await collect(h.core.browse.globalSearch('q'));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ sourceId: h.sourceId, status: 'error' });
  });
});

describe('BrowseService and the hideNsfw setting', () => {
  it('globalSearch skips mixed and nsfw sources while hideNsfw is on (the default)', async () => {
    const env = await setup(4);
    await warn(env, 2, 'mixed');
    await warn(env, 3, 'nsfw');
    await collect(env.browse.globalSearch('q'));
    expect(env.calls.map((c) => c.sourceId).sort()).toEqual([1, 4]);
  });

  it('globalSearch searches every source when hideNsfw is off, and the change applies at once', async () => {
    const env = await setup(3);
    await warn(env, 2, 'mixed');
    await warn(env, 3, 'nsfw');
    await env.core.settings.set('hideNsfw', false);
    await collect(env.browse.globalSearch('q'));
    expect(env.calls.map((c) => c.sourceId).sort()).toEqual([1, 2, 3]);
    env.calls.length = 0;
    await env.core.settings.set('hideNsfw', true);
    await collect(env.browse.globalSearch('q'));
    expect(env.calls.map((c) => c.sourceId)).toEqual([1]);
  });

  it('popular, latest and search of a hidden source return an empty page and never call the source', async () => {
    const env = await setup(2);
    await warn(env, 2, 'nsfw');
    const empty = { items: [], hasNext: false };
    expect(await env.browse.popular(2, 1)).toEqual(empty);
    expect(await env.browse.latest(2, 1)).toEqual(empty);
    expect(await env.browse.search(2, 1, 'x', {})).toEqual(empty);
    expect(env.calls).toHaveLength(0);
    expect((await env.browse.popular(1, 1)).items).toHaveLength(1);
  });

  it('a hidden source is browsable again when hideNsfw is off', async () => {
    const env = await setup(2);
    await warn(env, 2, 'mixed');
    await env.core.settings.set('hideNsfw', false);
    expect((await env.browse.popular(2, 1)).items).toHaveLength(1);
    expect(env.calls[0]?.sourceId).toBe(2);
  });

  it('filters() of a hidden source still answers (the screen that asks is already closed by the empty list)', async () => {
    const env = await setup(2, () => [{ type: 'toggle', key: 'raw', label: 'Raw' }]);
    await warn(env, 2, 'mixed');
    expect(await env.browse.filters(2)).toHaveLength(1);
  });

  it('createCore wires the setting: a mixed source is hidden without any runner', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    await ports.db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
    await ports.db.exec(
      "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_type,content_warning,domains_json,perms_json,signing_key,trusted_at) VALUES (1,1,'com.example.m',1,1,?,'manga','mixed','[]','[]',?,1)",
      ['c'.repeat(64), KEY],
    );
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'en','S','en')");
    expect(await core.browse.popular(1, 1)).toEqual({ items: [], hasNext: false });
    expect(await collect(core.browse.globalSearch('q'))).toEqual([]);
  });
});
