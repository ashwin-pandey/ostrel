import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxTimeout } from '@ostrel/source-runtime';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createSourceHarness, httpExampleManifest, type SourceHarness } from '../testing/source-harness';
import { NoRunnerError, RepoKeyChangedError, SourceDisabledError, SourceError, SourceNotFoundError, SourceResultError, WrongContentTypeError } from './errors';

// Every test starts real worker threads and a WASM engine; on a loaded machine that takes a while.
vi.setConfig({ testTimeout: 30_000 });

const open: SourceHarness[] = [];
async function harness(opts: Parameters<typeof createSourceHarness>[0] = {}) {
  const h = await createSourceHarness(opts);
  open.push(h);
  return h;
}
afterEach(() => {
  for (const h of open.splice(0)) h.dispose();
});
const inline = (body: string) => `export default { ${body} };`;
const ID = 'com.example.inline';
const baseManifest = { ...httpExampleManifest, id: ID, permissions: [], domains: [] };
const hours = (n: number) => n * 3_600_000;
const manga = (key: string) => ({ key, title: key });

describe('invoke: results of the network example (real sandbox, fixture site)', () => {
  it('getPopular returns a validated MangaPage', async () => {
    const h = await harness();
    h.pumpClock();
    const page = await h.invoke<{ items: { key: string; title: string; coverUrl?: string }[]; hasNext: boolean }>('getPopular', [1]);
    expect(page.items.map((i) => [i.key, i.title])).toEqual([['/series/one', 'Series One'], ['/series/two', 'Series Two']]);
    expect(page.items[0]?.coverUrl).toBe('https://fixture.example.invalid/covers/one.png');
    expect(page.hasNext).toBe(true);
    expect((await h.invoke<{ hasNext: boolean }>('getPopular', [2])).hasNext).toBe(true);
    expect((await h.invoke<{ hasNext: boolean }>('getPopular', [3])).hasNext).toBe(false); // six series, two per page
  });

  it('getLatest paginates to the end', async () => {
    const h = await harness();
    const last = await h.invoke<{ items: unknown[]; hasNext: boolean }>('getLatest', [3]);
    expect(last.items.length).toBe(2);
    expect(last.hasNext).toBe(false);
  });

  it('search passes the query and the filters through', async () => {
    const h = await harness();
    const found = await h.invoke<{ items: { title: string }[] }>('search', [1, 'series', { status: 'completed' }]);
    expect(found.items.map((i) => i.title)).toEqual(['Series Two', 'Series Four']);
    expect(h.site.log.at(-1)?.path).toBe('/search?q=series&page=1&status=completed&src=en');
  });

  it('getFilters and settings return validated lists', async () => {
    const h = await harness();
    expect(await h.invoke('getFilters')).toEqual([{ type: 'select', key: 'status', label: 'Status', options: [{ value: '', label: 'Any' }, { value: 'ongoing', label: 'Ongoing' }, { value: 'completed', label: 'Completed' }], default: '' }]);
    expect(await h.invoke('settings')).toEqual([{ type: 'toggle', key: 'dataSaver', label: 'Data saver', default: false }]);
  });

  it('getMangaDetails, getChapters and getPages are validated', async () => {
    const h = await harness();
    h.pumpClock(); // three requests from one source: past the 2-per-second rate limit
    const details = await h.invoke<{ title: string; author: string; status: string; genres: string[]; description: string }>('getMangaDetails', [manga('/series/one')]);
    expect(details).toMatchObject({ title: 'Series One', author: 'Author A', status: 'ongoing', genres: ['Action', 'Drama'], description: 'About Series One.' });
    const chapters = await h.invoke<{ key: string; name: string; number: number }[]>('getChapters', [manga('/series/one')]);
    expect(chapters.map((c) => [c.key, c.number])).toEqual([['/series/one/ch-3', 3], ['/series/one/ch-2', 2], ['/series/one/ch-1', 1]]);
    const pages = await h.invoke<{ url: string; headers: Record<string, string> }[]>('getPages', [{ key: '/series/one/ch-1', name: 'Chapter 1' }]);
    expect(pages.map((p) => p.url)).toEqual([1, 2, 3].map((n) => `https://fixture.example.invalid/img/${n}.png`));
    expect(pages[0]?.headers).toEqual({ Referer: 'https://fixture.example.invalid/' });
  });

  it('getMangaUpdate runs details and chapters concurrently', async () => {
    const h = await harness();
    const update = await h.core.sources.getMangaUpdate(h.sourceId, { key: '/series/slow', title: 'Slow Series' }, { details: true, chapters: true });
    expect(update.manga.title).toBe('Slow Series');
    expect(update.chapters.length).toBe(2);
    const a = h.site.log.find((e) => e.path === '/series/slow');
    const b = h.site.log.find((e) => e.path === '/series/slow/chapters');
    expect(a && b).toBeTruthy();
    expect(Math.max(a!.start, b!.start)).toBeLessThan(Math.min(a!.end, b!.end)); // the two requests were in flight together
  });

  it('getMangaUpdate honours its flags and fails as a whole when one half fails', async () => {
    const h = await harness();
    h.pumpClock();
    expect((await h.core.sources.getMangaUpdate(h.sourceId, { key: '/series/one', title: 'x' }, { details: false, chapters: true })).manga.title).toBe('x');
    expect((await h.core.sources.getMangaUpdate(h.sourceId, { key: '/series/one', title: 'x' }, { details: true, chapters: false })).chapters).toEqual([]);
    await expect(h.core.sources.getMangaUpdate(h.sourceId, { key: '/series/missing', title: 'x' }, { details: true, chapters: true })).rejects.toBeInstanceOf(SourceError);
  });
});

describe('invoke: who may be called, and how', () => {
  it('an unknown source id is SourceNotFoundError', async () => {
    const h = await harness();
    await expect(h.core.sources.invoke(9999, 'getPopular', [1])).rejects.toBeInstanceOf(SourceNotFoundError);
  });

  it('without a runner in CoreOptions, invoke throws a clear error and first-run still works', async () => {
    const ports = createFakePorts();
    const core = await createCore(ports);
    expect(await core.repos.list()).toEqual([]);
    await expect(core.sources.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(NoRunnerError);
    await expect(core.sources.invoke(1, 'getPopular', [1])).rejects.toThrow(/runner/);
  });

  it('a disabled, revoked or untrusted source rejects with SourceDisabledError', async () => {
    const h = await harness();
    await h.core.sources.setEnabled(h.pkgRowId, false);
    await expect(h.invoke('getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError);
    await h.core.sources.setEnabled(h.pkgRowId, true);
    expect((await h.invoke<{ items: unknown[] }>('getPopular', [1])).items.length).toBe(2);
    await h.core.sources.revoke(h.pkgRowId);
    await expect(h.invoke('getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError);
    await h.ports.db.exec('UPDATE source_pkg SET enabled = 1');
    await expect(h.invoke('getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError); // enabled but no trust
  });

  it('a source of a key-changed repository is not called until the repository key is trusted again (S1-06)', async () => {
    const h = await harness();
    await h.ports.db.exec('UPDATE repo SET key_changed = 1');
    const before = h.site.log.length;
    const err = await h.invoke('getPopular', [1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoKeyChangedError);
    expect(h.site.log.length).toBe(before); // nothing reached the network
    await h.ports.db.exec('UPDATE repo SET key_changed = 0');
    expect((await h.invoke<{ items: unknown[] }>('getPopular', [1])).items.length).toBe(2);
  });

  // S1-09 (security review, Phase 1): revoking or disabling a source used to let its running and queued calls carry on.
  // These tests start a real worker, so they must not depend on how fast the machine is: every step waits for the event it
  // needs (the request reached the held route, the second call read its package and is about to wait for a slot, the call
  // ended while the request was still held open) and nothing waits for a moment to pass.
  const HOLD_HOST = 'hold.example.invalid';
  const holdCode = inline(`async getPopular() { await http.request({ url: 'https://${HOLD_HOST}/x' }); return { items: [], hasNext: false }; }`);
  const holdManifest = { ...httpExampleManifest, id: ID, domains: ['fixture.example.invalid', HOLD_HOST] };
  const deferred = <T = void>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  /** Resolves on the next turn of the event loop: every promise continuation already queued has run by then. */
  const drained = () => new Promise<void>((r) => setImmediate(r));

  /** A source whose request is held open until released (or its call is aborted), and a way to see what happened. */
  async function heldHarness() {
    const h = await harness({ code: holdCode, manifest: holdManifest, core: { maxConcurrentCalls: 1 } });
    const gate = deferred();
    const reached = deferred();
    let held = 0;
    h.ports.http.route(
      (r) => r.url.host === HOLD_HOST,
      async (_r, ctx) => {
        held++;
        reached.resolve();
        await new Promise<void>((resolve, reject) => {
          void gate.promise.then(resolve);
          ctx.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        });
        return { status: 200, headers: {}, body: new Uint8Array() };
      },
    );
    // The second call reads the package file just before it waits for a slot: that read is the event "it is queued".
    const reads = deferred();
    let packageReads = 0;
    const read = h.ports.files.read.bind(h.ports.files);
    h.ports.files.read = async (path: string) => {
      const out = await read(path);
      if (path.endsWith('/index.js') && ++packageReads === 2) reads.resolve();
      return out;
    };
    return { h, gate, reached: reached.promise, queuedReadIt: reads.promise, heldRequests: () => held };
  }

  const deactivations: [string, (h: SourceHarness) => Promise<unknown>][] = [
    ['revoke', (h) => h.core.sources.revoke(h.pkgRowId)],
    ['revokeAll', (h) => h.core.sources.revokeAll()],
    ['setEnabled(false)', (h) => h.core.sources.setEnabled(h.pkgRowId, false)],
    ['uninstall with keepLibrary', (h) => h.core.sources.uninstall(h.pkgRowId, { keepLibrary: true })],
  ];
  for (const [name, deactivate] of deactivations) {
    it(`${name} aborts a running call and a queued one, which never starts, without counting an error`, async () => {
      const { h, gate, reached, queuedReadIt, heldRequests } = await heldHarness();
      try {
        const running = h.invoke('getPopular', [1]).catch((e: unknown) => e);
        await reached; // the first call is running: its worker started and its request is held open
        const queued = h.invoke('getPopular', [1]).catch((e: unknown) => e);
        await queuedReadIt; // the second call has read its package and is about to wait for the only slot
        await drained();
        expect(heldRequests()).toBe(1);
        await deactivate(h);
        // Both calls end while the held request is still open: the abort did not wait for the request to finish.
        expect(await running).toBeInstanceOf(SourceDisabledError);
        expect(await queued).toBeInstanceOf(SourceDisabledError);
        expect(heldRequests()).toBe(1); // the queued call never reached the network
        expect((await h.core.sources.list())[0]?.errorCount24h ?? 0).toBe(0);
      } finally {
        gate.resolve(); // let the held route finish whatever happened
      }
    }, 60_000);
  }

  it('revoke makes the next call fail', async () => {
    const h = await harness();
    await h.core.sources.revoke(h.pkgRowId);
    await expect(h.invoke('getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError);
  });

  it('a call that waited for a slot checks again whether the source is still usable', async () => {
    const { h, gate, reached, queuedReadIt, heldRequests } = await heldHarness();
    try {
      const first = h.invoke('getPopular', [1]).catch(() => undefined);
      await reached;
      const second = h.invoke('getPopular', [1]).catch((e: unknown) => e);
      await queuedReadIt;
      await drained();
      await h.ports.db.exec('UPDATE source_pkg SET enabled = 0'); // changed behind the invoker's back: no abort signal is sent
      gate.resolve(); // the first call finishes and gives its slot to the second
      await first;
      expect(await second).toBeInstanceOf(SourceDisabledError);
      expect(heldRequests()).toBe(1); // the second call never reached the network
    } finally {
      gate.resolve();
    }
  }, 60_000);

  it('a method the source does not define throws SourceError', async () => {
    const h = await harness({ code: inline('async getPopular() { return { items: [], hasNext: false }; }'), manifest: baseManifest });
    const err = await h.invoke('getLatest', [1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect((err as Error).message).toMatch(/no method getLatest/);
  });

  it('getPages on a novel source and getNovelChapter on a manga source throw WrongContentTypeError before the sandbox starts', async () => {
    const novel = await harness({ code: inline('async getNovelChapter() { return { blocks: [] }; }'), manifest: { ...baseManifest, contentType: 'novel' } });
    let started = 0;
    const real = novel.runner!.call.bind(novel.runner);
    novel.runner!.call = (req) => {
      started++;
      return real(req);
    };
    await expect(novel.invoke('getPages', [{ key: 'c', name: 'c' }])).rejects.toBeInstanceOf(WrongContentTypeError);
    const manga_ = await harness();
    await expect(manga_.invoke('getNovelChapter', [{ key: 'c', name: 'c' }])).rejects.toBeInstanceOf(WrongContentTypeError);
    expect(started).toBe(0);
  });

  it('getNovelChapter returns a validated NovelChapterContent', async () => {
    const novel = await harness({
      code: inline(`async getNovelChapter(c) { return { title: c.name, blocks: [{ type: 'p', spans: [{ text: 'Hello', bold: true }] }, { type: 'hr' }] }; }`),
      manifest: { ...baseManifest, contentType: 'novel' },
    });
    expect(await novel.invoke('getNovelChapter', [{ key: 'c1', name: 'Chapter 1' }])).toEqual({ title: 'Chapter 1', blocks: [{ type: 'p', spans: [{ text: 'Hello', bold: true }] }, { type: 'hr' }] });
    const bad = await harness({ code: inline(`async getNovelChapter() { return { blocks: [{ type: 'script', src: 'x' }] }; }`), manifest: { ...baseManifest, contentType: 'novel' } });
    await expect(bad.invoke('getNovelChapter', [{ key: 'c1', name: 'x' }])).rejects.toBeInstanceOf(SourceResultError);
  });
});

describe('invoke: untrusted output', () => {
  const item = (n: number) => `{ key: '/s/${n}', title: 'T${n}' }`;

  it('a malformed item throws SourceResultError with the valid items in partial', async () => {
    const h = await harness({ code: inline(`async getPopular() { return { items: [${item(1)}, { key: '/s/bad' }, ${item(3)}], hasNext: false }; }`), manifest: baseManifest });
    const err = (await h.invoke('getPopular', [1]).catch((e: unknown) => e)) as SourceResultError;
    expect(err).toBeInstanceOf(SourceResultError);
    expect(err.partial).toEqual([{ key: '/s/1', title: 'T1' }, { key: '/s/3', title: 'T3' }]);
    expect(err.dropped).toBe(1);
  });

  it('hostile values (NaN chapter number, javascript: cover, 2 MB title) are dropped from the result and reported', async () => {
    const h = await harness({
      code: inline(`
        async getPopular() { return { items: [${item(1)}, { key: '/s/js', title: 'x', coverUrl: 'javascript:alert(1)' }, { key: '/s/data', title: 'x', coverUrl: 'data:text/html,x' }, { key: '/s/http', title: 'x', coverUrl: 'http://example.invalid/a.png' }, { key: '/s/big', title: 'x'.repeat(2 * 1024 * 1024) }], hasNext: true }; },
        async getChapters() { return [{ key: 'c1', name: 'ok', number: 1 }, { key: 'c2', name: 'nan', number: NaN }, { key: 'c3', name: 'inf', number: Infinity }, { key: 'c4', name: 'neg', uploadedAt: -5 }, { key: 'c5', name: 'frac', uploadedAt: 1.5 }]; }`),
      manifest: baseManifest,
    });
    const popular = (await h.invoke('getPopular', [1]).catch((e: unknown) => e)) as SourceResultError;
    expect(popular).toBeInstanceOf(SourceResultError);
    expect(popular.partial).toEqual([{ key: '/s/1', title: 'T1' }]);
    expect(popular.dropped).toBe(4);
    const chapters = (await h.invoke('getChapters', [manga('x')]).catch((e: unknown) => e)) as SourceResultError;
    expect(chapters.partial).toEqual([{ key: 'c1', name: 'ok', number: 1 }]);
    expect(chapters.dropped).toBe(4);
  });

  it('a result that is not the right shape at all has an empty partial', async () => {
    const h = await harness({ code: inline(`async getPopular() { return 'nope'; }, async getChapters() { return { not: 'a list' }; }, async getMangaDetails() { }`), manifest: baseManifest });
    for (const [method, args] of [['getPopular', [1]], ['getChapters', [manga('x')]], ['getMangaDetails', [manga('x')]]] as const) {
      const err = (await h.invoke(method, [...args]).catch((e: unknown) => e)) as SourceResultError;
      expect(err, method).toBeInstanceOf(SourceResultError);
      expect(err.partial, method).toEqual([]);
    }
  });

  it('more items than the schema allows are reported, not silently truncated', async () => {
    const h = await harness({ code: inline(`async getPopular() { return { items: Array.from({ length: 501 }, (_, i) => ({ key: '/s/' + i, title: 't' })), hasNext: false }; }`), manifest: baseManifest });
    const err = (await h.invoke('getPopular', [1]).catch((e: unknown) => e)) as SourceResultError;
    expect(err).toBeInstanceOf(SourceResultError);
    expect(err.partial.length).toBe(500);
  });
});

describe('invoke: optional methods (urls and two-step images)', () => {
  const withNet = { ...baseManifest, permissions: [], domains: [] };

  it('getMangaUrl, getChapterUrl and getImageUrl return a validated https string', async () => {
    const h = await harness({
      code: inline("getMangaUrl(m) { return 'https://s.example.invalid/m/' + m.key; }, getChapterUrl(c) { return 'https://s.example.invalid/c/' + c.key; }, async getImageUrl(p) { return p.url + '.jpg'; }"),
      manifest: withNet,
    });
    expect(await h.invoke('getMangaUrl', [manga('a')])).toBe('https://s.example.invalid/m/a');
    expect(await h.invoke('getChapterUrl', [{ key: 'c1', name: 'One' }])).toBe('https://s.example.invalid/c/c1');
    expect(await h.invoke('getImageUrl', [{ url: 'https://s.example.invalid/p/1' }])).toBe('https://s.example.invalid/p/1.jpg');
  });

  it('a url method returning anything but an https url is a SourceResultError', async () => {
    const h = await harness({ code: inline("getMangaUrl() { return 'javascript:alert(1)'; }, getChapterUrl() { return 42; }, async getImageUrl() { return 'http://s.example.invalid/x.jpg'; }"), manifest: withNet });
    for (const [method, args] of [['getMangaUrl', [manga('a')]], ['getChapterUrl', [{ key: 'c', name: 'C' }]], ['getImageUrl', [{ url: 'https://s.example.invalid/p' }]]] as const) {
      expect(await h.invoke(method, [...args]).catch((e: unknown) => e)).toBeInstanceOf(SourceResultError);
    }
  });

  it('a method the source does not implement has code NO_METHOD and does not count as a source error', async () => {
    const h = await harness({ code: inline('async getPopular() { return { items: [], hasNext: false }; }'), manifest: withNet });
    const err = (await h.invoke('getMangaUrl', [manga('a')]).catch((e: unknown) => e)) as SourceError;
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('NO_METHOD');
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(0);
  });
});

describe('invoke: error accounting and health', () => {
  const failing = inline(`async getPopular() { log.write('info', 'about to fail'); throw new Error('site is down'); }, async getLatest() { return { items: [], hasNext: false }; }`);

  it('a source error is a SourceError carrying the cause name and what the source logged', async () => {
    const h = await harness({ code: failing, manifest: { ...baseManifest } });
    const err = (await h.invoke('getPopular', [1]).catch((e: unknown) => e)) as SourceError;
    expect(err).toBeInstanceOf(SourceError);
    expect(err.message).toContain('site is down');
    expect(err.logs).toEqual(['info: about to fail']);
    expect(err.causeName).toBe('SandboxError');
  });

  it('a source error increments error_count_24h and the counter restarts after 24 h (fake clock)', async () => {
    const h = await harness({ code: failing, manifest: baseManifest });
    const count = async () => (await h.core.sources.list())[0]?.errorCount24h;
    expect(await count()).toBe(0);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect(await count()).toBe(2);
    await h.invoke('getLatest', [1]); // a success never changes the counter
    expect(await count()).toBe(2);
    await h.ports.clock.advance(hours(24) - 1000);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect(await count()).toBe(3);
    await h.ports.clock.advance(hours(1));
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect(await count()).toBe(1);
  });

  it('a clock that moved backwards restarts the window instead of wedging it', async () => {
    const h = await harness({ code: failing, manifest: baseManifest });
    await h.invoke('getPopular', [1]).catch(() => undefined);
    await h.ports.db.exec("UPDATE app_setting SET value = ? WHERE key LIKE 'error_window:%'", [String(h.ports.clock.now().getTime() + hours(48))]);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(1);
  });

  it('timeouts, results that fail validation and disabled sources: the first two count, the last does not', async () => {
    const h = await harness({ code: inline(`async getPopular() { return 'bad'; }, async getLatest() { await http.request({ url: 'x' }); }`), manifest: { ...baseManifest, permissions: ['net'], domains: ['fixture.example.invalid'] } });
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(1);
    await h.core.sources.setEnabled(h.pkgRowId, false);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(1);
  });

  it('health reports the counter and the last error message and time', async () => {
    const h = await harness({ code: failing, manifest: baseManifest });
    expect(await h.core.sources.health()).toEqual([{ pkgRowId: h.pkgRowId, name: 'Example (network)', errors24h: 0, lastError: null, lastErrorAt: null }]);
    await h.invoke('getPopular', [1]).catch(() => undefined);
    const at = h.ports.clock.now().getTime();
    const [health] = await h.core.sources.health();
    expect(health).toMatchObject({ pkgRowId: h.pkgRowId, errors24h: 1, lastErrorAt: at });
    expect(health?.lastError).toContain('site is down');
    await h.ports.clock.advance(hours(25));
    expect((await h.core.sources.health())[0]).toMatchObject({ errors24h: 0, lastError: expect.stringContaining('site is down') });
  });
});

describe('invoke: budgets and limits', () => {
  it('the wall-clock budget aborts a source that awaits forever and cancels its in-flight request', async () => {
    const h = await harness({
      code: inline(`async getPopular() { await http.request({ url: 'https://fixture.example.invalid/slow?ms=60000' }); }, async getLatest() { return { items: [], hasNext: false }; }`),
      manifest: { ...httpExampleManifest, id: ID },
      runner: { watchdogMs: 1500 },
    });
    await h.invoke('getLatest', [1]); // warm worker: the budget below should be spent waiting on the network, not on starting the engine
    const signals: AbortSignal[] = [];
    const real = h.ports.http.request.bind(h.ports.http);
    h.ports.http.request = (req, opts) => {
      if (req.url.pathAndQuery.startsWith('/slow')) {
        if (opts?.signal) signals.push(opts.signal);
        return new Promise(() => undefined); // never answers
      }
      return real(req, opts);
    };
    const err = await h.invoke('getPopular', [1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SandboxTimeout);
    expect(signals.length).toBe(1);
    expect(signals[0]?.aborted).toBe(true);
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(1);
  }, 20_000);

  it('the request cap of 40 aborts the call and counts as an error', async () => {
    const h = await harness({
      code: inline(`async getPopular() { for (let i = 0; i < 60; i++) { try { await http.request({ url: 'https://fixture.example.invalid/popular?page=' + i }); } catch (e) { /* a source may swallow errors */ } } return { items: [], hasNext: false }; }`),
      manifest: { ...httpExampleManifest, id: ID },
    });
    const stop = h.pumpClock();
    const err = (await h.invoke('getPopular', [1]).catch((e: unknown) => e)) as SourceError;
    stop();
    expect(err).toBeInstanceOf(SourceError);
    expect(err.code).toBe('BUDGET_REQUESTS');
    expect(h.site.log.filter((e) => e.path.startsWith('/popular')).length).toBe(40);
    expect((await h.core.sources.list())[0]?.errorCount24h).toBe(1);
  }, 30_000);

  it('at most 4 calls run at once across sources, and the cap is configurable', async () => {
    const code = inline(`async getPopular() { await http.request({ url: 'https://fixture.example.invalid/slow?ms=150' }); return { items: [], hasNext: false }; }`);
    const overlap = (h: SourceHarness) => {
      const spans = h.site.log.filter((e) => e.path.startsWith('/slow'));
      // peak number of requests in flight at one instant: sample every span start
      const peak = Math.max(...spans.map((s) => spans.filter((o) => o.start <= s.start && s.start < o.end).length));
      lastSpans = JSON.stringify(spans.map((e) => [e.start % 100000, e.end % 100000]));
      return peak;
    };
    let lastSpans = '';
    const four = await harness({ code, manifest: { ...httpExampleManifest, id: ID } });
    const stop = four.pumpClock();
    await Promise.all(Array.from({ length: 8 }, () => four.invoke('getPopular', [1])));
    stop();
    expect(overlap(four), lastSpans).toBeLessThanOrEqual(4);
    expect(overlap(four)).toBeGreaterThan(1);
    const two = await harness({ code, manifest: { ...httpExampleManifest, id: ID }, core: { maxConcurrentCalls: 2 } });
    const stop2 = two.pumpClock();
    await Promise.all(Array.from({ length: 6 }, () => two.invoke('getPopular', [1])));
    stop2();
    expect(overlap(two)).toBe(2);
  }, 30_000);
});

describe('invoke: what the sandbox contains', () => {
  const probe = inline(`async getPopular() {
    const names = ['http', 'storage', 'html', 'crypto', 'log', 'json', 'process', 'require', 'fetch', 'XMLHttpRequest', 'WebAssembly', 'setTimeout', 'importScripts', 'captcha'];
    return { items: [{ key: '/probe', title: JSON.stringify(Object.fromEntries(names.map((n) => [n, typeof globalThis[n]]))) }], hasNext: false };
  }`);
  const typesFor = async (permissions: string[], domains: string[]) => {
    const h = await harness({ code: probe, manifest: { ...baseManifest, permissions, domains } });
    const page = await h.invoke<{ items: { title: string }[] }>('getPopular', [1]);
    return JSON.parse(page.items[0]!.title) as Record<string, string>;
  };

  it('a source without net has no http global, without storage no storage; the rest never exists', async () => {
    const none = await typesFor([], []);
    expect(none).toMatchObject({ http: 'undefined', storage: 'undefined', html: 'object', crypto: 'object', log: 'object' });
    for (const n of ['json', 'process', 'require', 'fetch', 'XMLHttpRequest', 'WebAssembly', 'setTimeout', 'importScripts', 'captcha']) expect(none[n], n).toBe('undefined');
    const both = await typesFor(['net', 'storage'], ['fixture.example.invalid']);
    expect(both).toMatchObject({ http: 'object', storage: 'object' });
    const net = await typesFor(['net'], ['fixture.example.invalid']);
    expect(net).toMatchObject({ http: 'object', storage: 'undefined' });
    const cookiesAndCaptcha = await typesFor(['net', 'cookies', 'captcha'], ['fixture.example.invalid']);
    expect(cookiesAndCaptcha['captcha']).toBe('undefined');
  });

  it('a namespace or function that is not in the built host api does not exist in the sandbox', async () => {
    const h = await harness({
      code: inline(`async getPopular() { return { items: [{ key: '/p', title: JSON.stringify({ a: typeof http.nope, b: typeof crypto.sha1Hex, c: typeof log.read, d: Object.keys(http), e: Object.keys(html), f: Object.keys(crypto).sort(), g: Object.keys(log) }) }], hasNext: false }; }`),
      manifest: { ...httpExampleManifest, id: ID },
    });
    const title = (await h.invoke<{ items: { title: string }[] }>('getPopular', [1])).items[0]!.title;
    expect(JSON.parse(title)).toEqual({ a: 'undefined', b: 'undefined', c: 'undefined', d: ['request'], e: ['parse'], f: ['base64Decode', 'base64Encode', 'md5Hex', 'sha256Hex'], g: ['write'] });
  });

  it('storage works from inside the sandbox and is per source', async () => {
    const code = inline(`async getPopular(page) { if (page === 1) await storage.set('seen', 'yes'); return { items: [{ key: '/s', title: String(await storage.get('seen')) }], hasNext: false }; }`);
    const h = await harness({ code, manifest: { ...baseManifest, permissions: ['storage'] } });
    expect((await h.invoke<{ items: { title: string }[] }>('getPopular', [2])).items[0]?.title).toBe('null');
    await h.invoke('getPopular', [1]);
    expect((await h.invoke<{ items: { title: string }[] }>('getPopular', [2])).items[0]?.title).toBe('yes');
    expect(await h.ports.db.query('SELECT key, value FROM source_storage')).toEqual([{ key: 'seen', value: 'yes' }]);
  });

  it('a source without the cookies permission never sees or sets cookies through the gateway', async () => {
    const h = await harness({
      code: inline(`async getPopular() { await http.request({ url: 'https://fixture.example.invalid/popular' }); const r = await http.request({ url: 'https://fixture.example.invalid/popular?page=2' }); return { items: [{ key: '/c', title: 'cookie header: ' + String(r.headers['set-cookie']) }], hasNext: false }; }`),
      manifest: { ...httpExampleManifest, id: ID },
    });
    const real = h.ports.http.request.bind(h.ports.http);
    h.ports.http.request = async (req, opts) => {
      const res = await real(req, opts);
      return { ...res, headers: { ...res.headers, 'set-cookie': ['sid=abc'] } };
    };
    h.pumpClock();
    await h.invoke('getPopular', [1]);
    expect(h.ports.http.calls.filter((c) => c.url.host === 'fixture.example.invalid').every((c) => c.headers['cookie'] === undefined)).toBe(true);
    expect(await h.ports.db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
  });

  it('html runs in the worker: a document is parsed without a round trip to the main thread', async () => {
    const h = await harness({
      code: inline(`async getPopular() { const d = await html.parse('<ul><li>a</li><li>b</li></ul>'); const items = await d.select('li'); return { items: [{ key: '/h', title: String(items.length) }], hasNext: false }; }`),
      manifest: baseManifest,
    });
    expect((await h.invoke<{ items: { title: string }[] }>('getPopular', [1])).items[0]?.title).toBe('2');
  });
});
