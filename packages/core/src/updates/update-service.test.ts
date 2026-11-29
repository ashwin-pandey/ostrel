import type { MangaStatus } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { MangaService, UpdateRunOptions } from '../core-api';
import { EmptyChapterListError } from '../library/merge-chapters';
import { createSettingsService } from '../settings/settings-service';
import { createFakeClock } from '../testing/fake-clock';
import { createFakePorts } from '../testing/fakes';
import { createUpdateService } from './update-service';

const KEY = 'a'.repeat(64);
const HOUR = 3_600_000;
const T0 = Date.parse('2026-12-10T12:00:00Z');

type Series = { id: number; source?: number; status?: MangaStatus; checked?: number | null; lastNew?: number | null; inLibrary?: boolean; strategy?: 'always' | 'once' };

/**
 * Sources 1..5 are usable; source 6 is revoked (untrusted); source 7 belongs to a repository whose key changed.
 * `refresh` is a script: each call is recorded and answers from `behave`.
 */
async function setup(series: Series[], opts: { rng?: () => number; instantSleep?: boolean } = {}) {
  const base = createFakePorts({ clock: createFakeClock(new Date(T0)) });
  await createCore(base);
  const sleeps: number[] = [];
  const ports = {
    ...base,
    clock: {
      ...base.clock,
      now: () => base.clock.now(),
      sleep: async (ms: number, signal?: AbortSignal) => {
        sleeps.push(ms);
        if (signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        if (opts.instantSleep === false) return base.clock.sleep(ms, signal);
      },
    },
  };
  const { db } = base;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1), (2,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY, 'https://r2.example.invalid/x', 'R2', 'b'.repeat(64)]);
  await db.exec('UPDATE repo SET key_changed = 1 WHERE id = 2');
  for (let i = 1; i <= 7; i++) {
    const repo = i === 7 ? 2 : 1;
    await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (?,?,?,1,1,?,'safe','[]','[]',?,?,1)", [i, repo, `p${i}`, 'c'.repeat(64), repo === 1 ? KEY : 'b'.repeat(64), i === 6 ? null : 5]);
    await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (?,?,'en',?,'en')", [i, i, `Source ${i}`]);
  }
  for (const s of series) {
    await db.exec('INSERT INTO manga(id,source_id,remote_key,title,status,last_checked_at,last_new_chapter_at,in_library,update_strategy) VALUES (?,?,?,?,?,?,?,?,?)', [
      s.id, s.source ?? 1, `k${s.id}`, `Series ${s.id}`, s.status ?? 'ongoing', s.checked === undefined ? T0 - 100 * HOUR : s.checked, s.lastNew === undefined ? T0 - 2 * 24 * HOUR : s.lastNew, s.inLibrary === false ? 0 : 1, s.strategy ?? 'always',
    ]);
  }
  const settings = createSettingsService(ports);

  type Call = { id: number; at: number; resolve(r?: { newCount: number }): void; reject(e: unknown): void };
  const calls: Call[] = [];
  const order: number[] = [];
  let behave: (id: number) => 'ok' | 'hold' | Error | { newCount: number } = () => 'ok';
  const manga = {
    refresh: (id: number, o?: { details?: boolean; chapters?: boolean }) => {
      order.push(id);
      expect(o).toEqual({ details: false, chapters: true });
      const verdict = behave(id);
      if (verdict === 'hold') {
        return new Promise((resolve, reject) => calls.push({ id, at: base.clock.now().getTime(), resolve: (r) => resolve({ manga: {}, chapters: [], newCount: r?.newCount ?? 0 }), reject }));
      }
      if (verdict instanceof Error) return Promise.reject(verdict);
      return Promise.resolve({ manga: {}, chapters: [], newCount: verdict === 'ok' ? 0 : verdict.newCount });
    },
  } as unknown as MangaService;

  let refreshing = new Set<number>();
  const service = createUpdateService(ports, { settings, manga, isRefreshing: (id) => refreshing.has(id), rng: opts.rng ?? (() => 0) });
  const lastChecked = async () => Object.fromEntries((await db.query<{ id: number; last_checked_at: number | null }>('SELECT id, last_checked_at FROM manga')).map((r) => [r.id, r.last_checked_at]));
  return {
    ports,
    base,
    db,
    settings,
    service,
    calls,
    order,
    sleeps,
    lastChecked,
    behave: (f: typeof behave) => (behave = f),
    setRefreshing: (ids: number[]) => (refreshing = new Set(ids)),
  };
}

const tick = async (n = 20) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
};

describe('UpdateService.run: triggers and the open throttle', () => {
  it('open within 6 h of the last run does nothing', async () => {
    const t = await setup([{ id: 1 }]);
    await t.settings.set('lastUpdateRunAt', T0 - 5 * HOUR);
    const r = await t.service.run({ trigger: 'open' });
    expect(r).toEqual({ checked: 0, skipped: 0, failed: 0, newChapters: 0, stoppedBy: 'done' });
    expect(t.order).toEqual([]);
  });

  it('open after 6 h runs', async () => {
    const t = await setup([{ id: 1 }]);
    await t.settings.set('lastUpdateRunAt', T0 - 6 * HOUR);
    expect((await t.service.run({ trigger: 'open' })).checked).toBe(1);
  });

  it('a last run in the future counts as stale', async () => {
    const t = await setup([{ id: 1 }]);
    await t.settings.set('lastUpdateRunAt', T0 + 30 * HOUR);
    expect((await t.service.run({ trigger: 'open' })).checked).toBe(1);
  });

  it('manual runs regardless of the last run and of the intervals', async () => {
    const t = await setup([{ id: 1, checked: T0 - HOUR }]);
    await t.settings.set('lastUpdateRunAt', T0 - HOUR);
    expect((await t.service.run({ trigger: 'manual' })).checked).toBe(1);
  });

  it('lastUpdateRunAt is stored after a run that checked something, and not after one that checked nothing', async () => {
    const t = await setup([{ id: 1, checked: T0 - HOUR }]); // not due on open
    await t.service.run({ trigger: 'open' });
    expect(await t.settings.get('lastUpdateRunAt')).toBeNull();
    await t.service.run({ trigger: 'manual' });
    expect(await t.settings.get('lastUpdateRunAt')).toBe(T0);
  });

  it('with no run option it behaves as open', async () => {
    const t = await setup([{ id: 1 }]);
    expect((await t.service.run()).checked).toBe(1);
  });
});

describe('UpdateService.run: who is checked', () => {
  it('only series in the library, per the policy, and counts the rest as skipped', async () => {
    const t = await setup([
      { id: 1 },
      { id: 2, inLibrary: false },
      { id: 3, status: 'completed' },
      { id: 4, checked: T0 - HOUR }, // not due yet
      { id: 5, source: 6 }, // revoked source
      { id: 6, source: 7 }, // key-changed repository
      { id: 7, strategy: 'once' },
    ]);
    const r = await t.service.run({ trigger: 'open' });
    expect(t.order).toEqual([1]);
    expect(r).toMatchObject({ checked: 1, skipped: 5, failed: 0, stoppedBy: 'done' }); // 3, 4, 5, 6, 7; series 2 is not in the library
  });

  it('completed series are checked when updateSkipCompleted is off', async () => {
    const t = await setup([{ id: 1, status: 'completed' }]);
    await t.settings.set('updateSkipCompleted', false);
    expect((await t.service.run({ trigger: 'open' })).checked).toBe(1);
  });

  it('series in an excluded category are never checked, even by a manual run', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }]);
    await t.db.exec("INSERT INTO category(id,name,sort) VALUES (1,'Skip',0), (2,'Keep',1)");
    await t.db.exec('INSERT INTO manga_category(manga_id, category_id) VALUES (1,1), (2,2)');
    await t.settings.set('updateExcludedCategoryIds', [1]);
    await t.service.run({ trigger: 'manual' });
    expect(t.order).toEqual([2]);
  });

  it('categoryIds limits a run to series in those categories', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }, { id: 3 }]);
    await t.db.exec("INSERT INTO category(id,name,sort) VALUES (1,'A',0), (2,'B',1)");
    await t.db.exec('INSERT INTO manga_category(manga_id, category_id) VALUES (1,1), (2,2), (3,2)');
    await t.service.run({ trigger: 'manual', categoryIds: [2] });
    expect(t.order.sort()).toEqual([2, 3]);
  });

  it('a series being refreshed by the user at the same moment is skipped', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }]);
    t.setRefreshing([1]);
    const r = await t.service.run({ trigger: 'open' });
    expect(t.order).toEqual([2]);
    expect(r).toMatchObject({ checked: 1, skipped: 1 });
  });

  it('series are ordered by last_checked_at ascending, never-checked first', async () => {
    const t = await setup([{ id: 1, checked: T0 - 50 * HOUR }, { id: 2, checked: T0 - 300 * HOUR }, { id: 3, checked: null }, { id: 4, checked: T0 - 120 * HOUR }]);
    await t.service.run({ trigger: 'open' });
    expect(t.order).toEqual([3, 2, 4, 1]);
  });

  it('maxSeries limits the run to the oldest-checked series', async () => {
    const t = await setup([{ id: 1, checked: T0 - 50 * HOUR }, { id: 2, checked: T0 - 300 * HOUR }, { id: 3, checked: T0 - 120 * HOUR }]);
    const r = await t.service.run({ trigger: 'open', maxSeries: 2 });
    expect(t.order).toEqual([2, 3]);
    expect(r.checked).toBe(2);
  });

  it('counts new chapters across series', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }]);
    t.behave((id) => ({ newCount: id === 1 ? 3 : 1 }));
    expect((await t.service.run({ trigger: 'open' })).newChapters).toBe(4);
  });
});

describe('UpdateService.run: politeness', () => {
  it('series of one source run one at a time with 1500 ms plus jitter between them (rng 0)', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }, { id: 3 }], { rng: () => 0 });
    await t.service.run({ trigger: 'open' });
    expect(t.sleeps).toEqual([1500, 1500]); // between three series, none after the last
  });

  it('the jitter stays below 1000 ms (rng 0.999)', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }], { rng: () => 0.999 });
    await t.service.run({ trigger: 'open' });
    expect(t.sleeps).toEqual([2499]);
  });

  it('one source never has two refreshes at once', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }]);
    t.behave(() => 'hold');
    const run = t.service.run({ trigger: 'open' });
    await tick();
    expect(t.calls.map((c) => c.id)).toEqual([1]);
    t.calls[0]?.resolve();
    await tick();
    expect(t.calls.map((c) => c.id)).toEqual([1, 2]);
    t.calls[1]?.resolve();
    await run;
  });

  it('three sources run at once and the fourth waits for one to finish', async () => {
    const t = await setup([{ id: 1, source: 1 }, { id: 2, source: 2 }, { id: 3, source: 3 }, { id: 4, source: 4 }]);
    t.behave(() => 'hold');
    const run = t.service.run({ trigger: 'open' });
    await tick();
    expect(t.calls).toHaveLength(3);
    t.calls[0]?.resolve();
    await tick();
    expect(t.calls).toHaveLength(4);
    for (const c of t.calls.slice(1)) c.resolve();
    await run;
  });

  it('three consecutive failures skip the rest of that source, while other sources go on', async () => {
    const t = await setup([{ id: 1, checked: T0 - 400 * HOUR }, { id: 2, checked: T0 - 390 * HOUR }, { id: 3, checked: T0 - 380 * HOUR }, { id: 4, checked: T0 - 370 * HOUR }, { id: 5, checked: T0 - 360 * HOUR }, { id: 6, source: 2 }]);
    t.behave((id) => (id === 6 ? 'ok' : new Error('source broke')));
    const r = await t.service.run({ trigger: 'open' });
    expect(t.order.filter((id) => id !== 6)).toEqual([1, 2, 3]); // 4 and 5 were never tried
    expect(r).toMatchObject({ checked: 1, failed: 3, skipped: 2 }); // series 6 is on source 2 and succeeds
  });

  it('a timeout is an ordinary failure, not an offline stop', async () => {
    const t = await setup([{ id: 1 }, { id: 2, source: 2 }]);
    t.behave((id) => (id === 1 ? Object.assign(new Error('slow'), { name: 'HttpTimeoutError' }) : 'ok'));
    expect((await t.service.run({ trigger: 'open' })).stoppedBy).toBe('done');
  });

  it('a success resets the failure count', async () => {
    const t = await setup([{ id: 1, checked: T0 - 400 * HOUR }, { id: 2, checked: T0 - 390 * HOUR }, { id: 3, checked: T0 - 380 * HOUR }, { id: 4, checked: T0 - 370 * HOUR }, { id: 5, checked: T0 - 360 * HOUR }]);
    t.behave((id) => (id === 3 ? 'ok' : new Error('x')));
    const r = await t.service.run({ trigger: 'open' });
    expect(t.order).toEqual([1, 2, 3, 4, 5]);
    expect(r).toMatchObject({ checked: 1, failed: 4 });
  });
});

describe('UpdateService.run: failures, stopping and status', () => {
  it('an offline first failure stops the run with stoppedBy offline and leaves last_checked_at untouched', async () => {
    const t = await setup([{ id: 1 }, { id: 2, source: 2 }]);
    t.behave(() => Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    const before = await t.lastChecked();
    const r = await t.service.run({ trigger: 'open' });
    expect(r.stoppedBy).toBe('offline');
    expect(r.checked).toBe(0);
    expect(await t.lastChecked()).toEqual(before);
    expect(await t.settings.get('lastUpdateRunAt')).toBeNull();
  });

  it('an empty chapter list from a source changes nothing and counts as failed', async () => {
    const t = await setup([{ id: 1 }]);
    t.behave(() => new EmptyChapterListError());
    const before = await t.lastChecked();
    const r = await t.service.run({ trigger: 'open' });
    expect(r).toMatchObject({ checked: 0, failed: 1, stoppedBy: 'done' });
    expect(await t.lastChecked()).toEqual(before);
  });

  it('cancel stops promptly, even while waiting between two series of one source', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }, { id: 3 }], { instantSleep: false });
    const run = t.service.run({ trigger: 'open' });
    await tick();
    expect(t.order).toEqual([1]); // now sleeping before series 2
    t.service.cancel();
    const r = await run;
    expect(r.stoppedBy).toBe('cancelled');
    expect(t.order).toEqual([1]);
  });

  it('an abort signal passed in stops the run the same way', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }]);
    const ac = new AbortController();
    t.behave(() => {
      ac.abort();
      return 'ok';
    });
    const r = await t.service.run({ trigger: 'open', signal: ac.signal });
    expect(r.stoppedBy).toBe('cancelled');
    expect(t.order).toEqual([1]);
  });

  it('budgetMs stops the run once the time is used up', async () => {
    const t = await setup([{ id: 1 }, { id: 2 }, { id: 3 }]);
    t.behave(() => {
      void t.base.clock.advance(60_000);
      return 'ok';
    });
    const opts: UpdateRunOptions = { trigger: 'open', budgetMs: 30_000 };
    const r = await t.service.run(opts);
    expect(r.stoppedBy).toBe('budget');
    expect(t.order).toEqual([1]);
  });

  it('status counts total, done and failed while running and settles afterwards', async () => {
    const t = await setup([{ id: 1 }, { id: 2, source: 2 }, { id: 3, source: 3 }]);
    t.behave((id) => (id === 2 ? new Error('x') : 'hold'));
    const seen: { running: boolean; total: number; done: number; failed: number }[] = [];
    t.service.subscribe((s) => seen.push({ ...s }));
    const run = t.service.run({ trigger: 'open' });
    await tick();
    expect(t.service.status()).toEqual({ running: true, total: 3, done: 1, failed: 1 });
    for (const c of t.calls) c.resolve();
    await run;
    expect(t.service.status()).toEqual({ running: false, total: 3, done: 3, failed: 1 });
    expect(seen.at(-1)).toEqual({ running: false, total: 3, done: 3, failed: 1 });
    expect(seen.some((s) => s.running && s.done === 1)).toBe(true);
  });

  it('a second run while running returns the same promise', async () => {
    const t = await setup([{ id: 1 }]);
    t.behave(() => 'hold');
    const a = t.service.run({ trigger: 'open' });
    const b = t.service.run({ trigger: 'manual' });
    expect(b).toBe(a);
    await tick();
    t.calls[0]?.resolve();
    await a;
    expect(t.order).toEqual([1]);
    const c = t.service.run({ trigger: 'manual' }); // after it finished, a new run is a new run
    expect(c).not.toBe(a);
    t.calls.length = 0;
    await tick();
    t.calls[0]?.resolve();
    await c;
  });

  it('unsubscribe stops notifications', async () => {
    const t = await setup([{ id: 1 }]);
    let n = 0;
    const off = t.service.subscribe(() => n++);
    off();
    await t.service.run({ trigger: 'open' });
    expect(n).toBe(0);
  });

  it('feed is part of the service', async () => {
    const t = await setup([{ id: 1 }]);
    expect(await t.service.feed({ limit: 5 })).toEqual([]);
  });
});
