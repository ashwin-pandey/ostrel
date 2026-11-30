import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { GatewayError } from '../net/errors';
import type { HttpRequest, HttpResponse } from '../ports';
import { SourceError } from '../sources/errors';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { createImageLoader } from './image-loader';
import { detectMime } from './magic';

const KEY = 'a'.repeat(64);
const HOST = 'img.example.invalid';
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const bytes = (head: number[], total: number) => Uint8Array.from({ length: total }, (_, i) => head[i] ?? 7);
const url = (n: number | string) => `https://${HOST}/p/${n}.png`;
const ok: HttpResponse = { status: 200, headers: {}, body: new Uint8Array() };

type Route = (req: HttpRequest) => Promise<{ status?: number; body: Uint8Array; contentType?: string }> | { status?: number; body: Uint8Array; contentType?: string };

async function setup(opts: { maxBytes?: number; maxImageBytes?: number; invoke?: NonNullable<Parameters<typeof createImageLoader>[1]>['invoke'] } = {}) {
  const ports: FakePorts = createFakePorts();
  await createCore(ports);
  const { db } = ports;
  await db.exec('INSERT INTO repo(id,url,name,signing_key,added_at,consented_at) VALUES (1,?,?,?,1,1)', ['https://r.example.invalid/x', 'R', KEY]);
  await db.exec(
    "INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,enabled) VALUES (1,1,'p',1,1,?,'safe',?,?,?,1,1)",
    ['c'.repeat(64), JSON.stringify([HOST]), JSON.stringify(['net']), KEY],
  );
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'en','S','en','https://img.example.invalid/')");
  let route: Route = () => ({ body: bytes(PNG, 100) });
  ports.http.route(
    (r) => r.url.host === HOST,
    async (r) => {
      const res = await route(r);
      if (r.saveTo) await ports.files.write(r.saveTo, res.body); // what a real adapter does
      return { ...ok, status: res.status ?? 200, headers: (res.contentType ? { 'content-type': [res.contentType] } : {}) as Record<string, string[]>, body: r.saveTo ? new Uint8Array() : res.body };
    },
  );
  const loader = createImageLoader(ports, { maxBytes: opts.maxBytes ?? 10_000, maxImageBytes: opts.maxImageBytes ?? 1_000, ...(opts.invoke ? { invoke: opts.invoke } : {}) });
  const req = (n: number | string, extra: Record<string, unknown> = {}) => ({ sourceId: 1, url: url(n), ...extra });
  const rows = () => db.query<{ key: string; size: number; mime: string; last_used: number; pinned: number }>('SELECT * FROM image_cache ORDER BY last_used, key');
  const files = async () => (await ports.files.list('cache/images')).sort();
  return { ports, db, loader, req, rows, files, setRoute: (r: Route) => (route = r), fetches: () => ports.http.calls.length };
}

describe('detectMime', () => {
  it('recognises JPEG, PNG, WebP, GIF and AVIF headers and returns null for HTML', () => {
    const webp = [...'RIFF'].map((c) => c.charCodeAt(0)).concat([1, 2, 3, 4], [...'WEBP'].map((c) => c.charCodeAt(0)));
    const avif = [0, 0, 0, 0x1c, ...[...'ftypavif'].map((c) => c.charCodeAt(0))];
    const gif = [...'GIF89a'].map((c) => c.charCodeAt(0));
    expect(detectMime(Uint8Array.from(JPEG))).toBe('image/jpeg');
    expect(detectMime(Uint8Array.from(PNG))).toBe('image/png');
    expect(detectMime(Uint8Array.from(webp))).toBe('image/webp');
    expect(detectMime(Uint8Array.from(gif))).toBe('image/gif');
    expect(detectMime(Uint8Array.from(avif))).toBe('image/avif');
    expect(detectMime(new TextEncoder().encode('<!DOCTYPE html><html>'))).toBeNull();
    expect(detectMime(new Uint8Array())).toBeNull();
    expect(detectMime(Uint8Array.from([...'RIFF'].map((c) => c.charCodeAt(0)).concat([1, 2, 3, 4], [...'WAVE'].map((c) => c.charCodeAt(0)))))).toBeNull();
  });
});

describe('ImageLoader.load', () => {
  it('first load fetches through the gateway with the source Referer header and caches the file', async () => {
    const { loader, req, ports, rows, files } = await setup();
    const img = await loader.load(req(1, { headers: { Referer: 'https://img.example.invalid/series/' } }));
    expect(img).toMatchObject({ mime: 'image/png', size: 100 });
    expect(img.path).toMatch(/^cache\/images\/[0-9a-f]{64}$/);
    expect(ports.http.calls).toHaveLength(1);
    expect(ports.http.calls[0]?.headers['referer']).toBe('https://img.example.invalid/series/');
    expect(ports.http.calls[0]?.saveTo).toMatch(/^cache\/images\/\.tmp-/);
    expect((await ports.files.stat(img.path))?.size).toBe(100);
    expect(await rows()).toHaveLength(1);
    expect(await files()).toEqual([img.path.split('/').pop()]);
  });

  it('without page headers the source home address is the Referer', async () => {
    const { loader, req, ports } = await setup();
    await loader.load(req(1));
    expect(ports.http.calls[0]?.headers['referer']).toBe('https://img.example.invalid/');
  });

  it('second load is served from cache with no network call', async () => {
    const { loader, req, fetches } = await setup();
    const a = await loader.load(req(1));
    const b = await loader.load(req(1));
    expect(b).toEqual(a);
    expect(fetches()).toBe(1);
  });

  it('a response whose saved file is HTML is rejected and deleted even with an image content-type header', async () => {
    const { loader, req, setRoute, files, rows } = await setup();
    setRoute(() => ({ body: new TextEncoder().encode('<html>blocked</html>'), contentType: 'image/png' }));
    await expect(loader.load(req(1))).rejects.toMatchObject({ name: 'ImageError', code: 'NOT_AN_IMAGE' });
    expect(await files()).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('a non-200 answer is rejected and leaves nothing behind', async () => {
    const { loader, req, setRoute, files } = await setup();
    setRoute(() => ({ status: 404, body: bytes(PNG, 10) }));
    await expect(loader.load(req(1))).rejects.toMatchObject({ code: 'BAD_STATUS' });
    expect(await files()).toEqual([]);
  });

  it('image over maxImageBytes is rejected and not cached', async () => {
    const { loader, req, setRoute, files, rows } = await setup({ maxImageBytes: 500 });
    setRoute(() => ({ body: bytes(PNG, 501) }));
    await expect(loader.load(req(1))).rejects.toMatchObject({ code: 'TOO_LARGE' });
    expect(await files()).toEqual([]);
    expect(await rows()).toEqual([]);
    setRoute(() => ({ body: bytes(PNG, 500) }));
    await expect(loader.load(req(1))).resolves.toMatchObject({ size: 500 });
  });

  it('two concurrent loads of one url make one fetch', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setRoute(async () => {
      await gate;
      return { body: bytes(PNG, 50) };
    });
    const [a, b] = [loader.load(req(1)), loader.load(req(1))];
    await new Promise((r) => setTimeout(r, 5));
    release();
    expect(await a).toEqual(await b);
    expect(fetches()).toBe(1);
  });

  it('aborting a load leaves no cache file or row, and the late answer is discarded', async () => {
    const { loader, req, setRoute, files, rows } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setRoute(async () => {
      await gate;
      return { body: bytes(PNG, 50) };
    });
    const ac = new AbortController();
    const p = loader.load(req(1), ac.signal);
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await new Promise((r) => setTimeout(r, 20));
    expect(await files()).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('one caller aborting does not cancel a fetch another caller still wants', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    setRoute(async () => {
      await gate;
      return { body: bytes(PNG, 50) };
    });
    const ac = new AbortController();
    const a = loader.load(req(1), ac.signal);
    const b = loader.load(req(1));
    await new Promise((r) => setTimeout(r, 5));
    ac.abort();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await expect(b).resolves.toMatchObject({ size: 50 });
    expect(fetches()).toBe(1);
  });

  it('a failed fetch (network error) leaves nothing and the next load tries again', async () => {
    const { loader, req, setRoute, files, fetches } = await setup();
    setRoute(() => {
      throw new Error('boom');
    });
    await expect(loader.load(req(1))).rejects.toThrow('boom');
    expect(await files()).toEqual([]);
    setRoute(() => ({ body: bytes(PNG, 50) }));
    await expect(loader.load(req(1))).resolves.toMatchObject({ size: 50 });
    expect(fetches()).toBe(2);
  });

  it('image host outside the source domains is rejected by the gateway', async () => {
    const { loader, fetches } = await setup();
    await expect(loader.load({ sourceId: 1, url: 'https://elsewhere.example.invalid/p.png' })).rejects.toBeInstanceOf(GatewayError);
    expect(fetches()).toBe(0);
  });

  it('a disabled, untrusted or unknown source loads nothing', async () => {
    const { loader, req, db, fetches } = await setup();
    await db.exec('UPDATE source_pkg SET enabled = 0');
    await expect(loader.load(req(1))).rejects.toMatchObject({ name: 'SourceDisabledError' });
    await db.exec('UPDATE source_pkg SET enabled = 1, trusted_at = NULL');
    await expect(loader.load(req(1))).rejects.toMatchObject({ name: 'SourceDisabledError' });
    await expect(loader.load({ sourceId: 99, url: url(1) })).rejects.toMatchObject({ name: 'SourceNotFoundError' });
    expect(fetches()).toBe(0);
  });

  it('a source of a key-changed repository fetches nothing, like invoke; images already cached are still served', async () => {
    const { loader, req, db, fetches } = await setup();
    await loader.load(req(1));
    await db.exec('UPDATE repo SET key_changed = 1');
    const before = fetches();
    await expect(loader.load(req(2))).rejects.toMatchObject({ name: 'RepoKeyChangedError' });
    expect(fetches()).toBe(before);
    await expect(loader.load(req(1))).resolves.toMatchObject({ size: 100 }); // cached: no network involved
    expect(fetches()).toBe(before);
    await db.exec('UPDATE repo SET key_changed = 0');
    await expect(loader.load(req(2))).resolves.toMatchObject({ size: 100 });
  });

  it('a cache row whose file is gone is fetched again instead of served', async () => {
    const { loader, req, ports, fetches } = await setup();
    const img = await loader.load(req(1));
    await ports.files.remove(img.path);
    await loader.load(req(1));
    expect(fetches()).toBe(2);
    expect((await ports.files.stat(img.path))?.size).toBe(100);
  });

  it('uses imageUrl when the page gives one; the cache key follows the image address', async () => {
    const { loader, req, ports } = await setup();
    const a = await loader.load(req(1, { imageUrl: `https://${HOST}/real/1.png` }));
    const b = await loader.load(req(2, { imageUrl: `https://${HOST}/real/1.png` }));
    expect(b.path).toBe(a.path);
    expect(ports.http.calls).toHaveLength(1);
    expect(ports.http.calls[0]?.url.pathAndQuery).toBe('/real/1.png');
  });
});

describe('ImageLoader two-step sources', () => {
  it('resolves the page url through getImageUrl once, then loads the image', async () => {
    const calls: unknown[][] = [];
    const invoke = (async (_id: number, method: string, args: unknown[]) => {
      calls.push([method, ...args]);
      return `https://${HOST}/real/7.png`;
    }) as never;
    const { loader, req, ports } = await setup({ invoke });
    await loader.load(req(7, { headers: { Referer: 'https://img.example.invalid/x' } }));
    expect(calls).toEqual([['getImageUrl', { url: url(7), headers: { Referer: 'https://img.example.invalid/x' } }]]);
    expect(ports.http.calls[0]?.url.pathAndQuery).toBe('/real/7.png');
  });

  it('a source without getImageUrl is asked once, then its page urls are loaded directly', async () => {
    let asked = 0;
    const invoke = (async () => {
      asked++;
      throw new SourceError('source has no method getImageUrl', { code: 'NO_METHOD' });
    }) as never;
    const { loader, req, ports } = await setup({ invoke });
    await loader.load(req(1));
    await loader.load(req(2));
    await loader.load(req(3));
    expect(asked).toBe(1);
    expect(ports.http.calls.map((c) => c.url.pathAndQuery)).toEqual(['/p/1.png', '/p/2.png', '/p/3.png']);
  });

  it('a real failure in getImageUrl fails the load', async () => {
    const invoke = (async () => {
      throw new SourceError('boom');
    }) as never;
    const { loader, req, fetches } = await setup({ invoke });
    await expect(loader.load(req(1))).rejects.toBeInstanceOf(SourceError);
    expect(fetches()).toBe(0);
  });
});

describe('ImageLoader cache size and pinning', () => {
  async function fill(s: Awaited<ReturnType<typeof setup>>, ns: number[], size = 400) {
    s.setRoute(() => ({ body: bytes(PNG, size) }));
    for (const n of ns) {
      await s.ports.clock.advance(10);
      await s.loader.load(s.req(n));
    }
  }

  it('exceeding maxBytes evicts the least recently used entries first', async () => {
    const s = await setup({ maxBytes: 1_000 });
    await fill(s, [1, 2, 3]); // 1200 > 1000: image 1 goes
    expect(await s.loader.usage()).toEqual({ bytes: 800, count: 2 });
    const before = s.fetches();
    await s.loader.load(s.req(2));
    await s.loader.load(s.req(3));
    expect(s.fetches()).toBe(before);
    expect(await s.files()).toHaveLength(2);
  });

  it('a load refreshes last_used so a hot image survives eviction', async () => {
    const s = await setup({ maxBytes: 1_000 });
    await fill(s, [1, 2]);
    await s.ports.clock.advance(10);
    await s.loader.load(s.req(1)); // 1 is now newer than 2
    await fill(s, [3]);
    const before = s.fetches();
    await s.loader.load(s.req(1));
    expect(s.fetches()).toBe(before); // 1 survived
    await s.loader.load(s.req(2));
    expect(s.fetches()).toBe(before + 1); // 2 was evicted
  });

  it('pinned entries survive eviction, even when that leaves the cache over its cap', async () => {
    const s = await setup({ maxBytes: 1_000 });
    await fill(s, [1]);
    await s.loader.pin([s.req(1)], true);
    await fill(s, [2, 3, 4]);
    const before = s.fetches();
    await s.loader.load(s.req(1));
    expect(s.fetches()).toBe(before);
    expect((await s.rows()).filter((r) => r.pinned === 1)).toHaveLength(1);
  });

  it('pinning an image that is not cached yet pins it when it is first loaded', async () => {
    const s = await setup({ maxBytes: 1_000 });
    await s.loader.pin([s.req(1)], true);
    await fill(s, [1, 2, 3, 4]);
    expect((await s.rows()).find((r) => r.pinned === 1)).toBeDefined();
    const before = s.fetches();
    await s.loader.load(s.req(1));
    expect(s.fetches()).toBe(before);
  });

  it('unpinning makes an entry evictable again and trims the cache', async () => {
    const s = await setup({ maxBytes: 1_000 });
    await fill(s, [1]);
    await s.loader.pin([s.req(1)], true);
    await fill(s, [2, 3, 4]);
    await s.loader.pin([s.req(1)], false);
    expect((await s.loader.usage()).bytes).toBeLessThanOrEqual(1_000);
    expect((await s.rows()).some((r) => r.pinned === 1)).toBe(false);
  });

  it('clear removes files and rows, usage reports 0, and pins are kept', async () => {
    const s = await setup();
    await fill(s, [1, 2]);
    await s.loader.pin([s.req(1)], true);
    await s.loader.clear();
    expect(await s.loader.usage()).toEqual({ bytes: 0, count: 0 });
    expect(await s.files()).toEqual([]);
    await fill(s, [1]);
    expect((await s.rows())[0]?.pinned).toBe(1);
  });

  it('orphan files and half-written temp files from a crash are swept at first use', async () => {
    const s = await setup();
    await s.ports.files.write('cache/images/.tmp-old', bytes(PNG, 10));
    await s.ports.files.write(`cache/images/${'f'.repeat(64)}`, bytes(PNG, 10));
    await s.loader.load(s.req(1));
    expect(await s.files()).toHaveLength(1);
  });
});

describe('ImageLoader.prefetch', () => {
  it('never runs more than 2 fetches at once and fills the cache', async () => {
    const s = await setup();
    let active = 0;
    let peak = 0;
    s.setRoute(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 10));
      active--;
      return { body: bytes(PNG, 20) };
    });
    s.loader.prefetch([1, 2, 3, 4, 5].map((n) => s.req(n)));
    await new Promise((r) => setTimeout(r, 120));
    expect(peak).toBe(2);
    expect((await s.loader.usage()).count).toBe(5);
  });

  it('yields to a visible load and ignores failures', async () => {
    const s = await setup();
    const order: string[] = [];
    s.setRoute(async (r) => {
      order.push(r.url.pathAndQuery);
      if (r.url.pathAndQuery === '/p/2.png') throw new Error('nope');
      await new Promise((res) => setTimeout(res, 15));
      return { body: bytes(PNG, 20) };
    });
    s.loader.prefetch([s.req(1), s.req(2), s.req(3), s.req(4)]);
    await new Promise((r) => setTimeout(r, 2));
    const visible = s.loader.load(s.req(9));
    await visible;
    await new Promise((r) => setTimeout(r, 150));
    expect(order).toContain('/p/9.png');
    expect(order.filter((p) => p !== '/p/9.png').length).toBe(4); // all prefetches ran, the failing one did not stop the rest
    expect((await s.loader.usage()).count).toBe(4); // 1, 3, 4 and 9
  });
});

describe('ImageLoader: a retry after an abort or a failure works (ITT-98 L27)', () => {
  const deferred = <T = void>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };
  const png = () => ({ body: bytes(PNG, 100) });

  it('a caller that comes after the last waiter aborted gets an image, not the abort of the entry that is winding down', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    const gate = deferred();
    const entered = deferred();
    setRoute(async () => {
      entered.resolve();
      await gate.promise;
      return png();
    });
    const first = new AbortController();
    const one = loader.load(req(1), first.signal).catch((e: unknown) => e);
    await entered.promise; // the fetch is running
    first.abort(); // the page scrolled away: the last waiter is gone
    expect(await one).toMatchObject({ name: 'AbortError' });
    const two = loader.load(req(1)); // Retry, or a reconnect: the same image again
    gate.resolve();
    await expect(two).resolves.toMatchObject({ mime: 'image/png', size: 100 });
    expect(fetches()).toBe(2); // a fresh fetch, not the aborted one
  });

  it('a fetch that failed offline is retried after the network is back and succeeds, with nothing stale carried over', async () => {
    const calls: string[] = [];
    const invoke = (async (_id: number, method: string) => {
      calls.push(method);
      return url('resolved');
    }) as NonNullable<Parameters<typeof createImageLoader>[1]>['invoke'];
    const { loader, req, setRoute, rows, files, fetches } = await setup({ invoke });
    setRoute(() => {
      throw new Error('network request failed');
    });
    await expect(loader.load(req(1))).rejects.toThrow(/network request failed/);
    expect(await files()).toEqual([]); // no temporary file left
    setRoute(() => png()); // the network is back
    await expect(loader.load(req(1))).resolves.toMatchObject({ mime: 'image/png' });
    expect(fetches()).toBe(2);
    expect(calls).toEqual(['getImageUrl', 'getImageUrl']); // the source's address resolution is asked again, not remembered as missing
    expect(await rows()).toHaveLength(1);
    expect((await files()).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
  });

  it('a failed source call for the address does not switch address resolution off for the package', async () => {
    let n = 0;
    const invoke = (async () => {
      if (++n === 1) throw new SourceError('the source is down', { code: 'SOURCE_ERROR' });
      return url('resolved');
    }) as NonNullable<Parameters<typeof createImageLoader>[1]>['invoke'];
    const { loader, req } = await setup({ invoke });
    await expect(loader.load(req(1))).rejects.toThrow(/source is down/);
    await expect(loader.load(req(1))).resolves.toMatchObject({ mime: 'image/png' });
    expect(n).toBe(2);
  });

  it('a fetch that hangs for ever after every caller aborted does not block a later load of the same image', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    const hung = deferred();
    let call = 0;
    setRoute(async () => {
      if (++call === 1) {
        hung.resolve();
        return new Promise(() => undefined); // an adapter that ignores the abort: never answers
      }
      return png();
    });
    const c = new AbortController();
    const one = loader.load(req(1), c.signal).catch((e: unknown) => e);
    await hung.promise;
    c.abort();
    expect(await one).toMatchObject({ name: 'AbortError' });
    await expect(loader.load(req(1))).resolves.toMatchObject({ mime: 'image/png' });
    expect(fetches()).toBe(2);
  }, 10_000);

  it('when the old fetch finally ends it does not take the new one out of the shared list: a third caller joins the new fetch', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    const releaseOld = deferred();
    const releaseNew = deferred();
    const firstIn = deferred();
    let call = 0;
    setRoute(async () => {
      const mine = ++call;
      if (mine === 1) {
        firstIn.resolve();
        await releaseOld.promise;
        return png();
      }
      await releaseNew.promise;
      return png();
    });
    const c = new AbortController();
    const one = loader.load(req(1), c.signal).catch((e: unknown) => e);
    await firstIn.promise;
    c.abort();
    await one;
    const two = loader.load(req(1)); // fresh fetch while the old one is still winding down
    await new Promise((r) => setImmediate(r));
    releaseOld.resolve(); // the old fetch ends now
    await new Promise((r) => setImmediate(r));
    const three = loader.load(req(1)); // must join the new fetch, not start a third
    releaseNew.resolve();
    await expect(Promise.all([two, three])).resolves.toHaveLength(2);
    expect(fetches()).toBe(2);
  });

  it('callers that did not abort keep sharing one fetch, and one caller aborting does not cancel it for the others', async () => {
    const { loader, req, setRoute, fetches } = await setup();
    const gate = deferred();
    const entered = deferred();
    setRoute(async () => {
      entered.resolve();
      await gate.promise;
      return png();
    });
    const c = new AbortController();
    const a = loader.load(req(1), c.signal).catch((e: unknown) => e);
    const b = loader.load(req(1));
    await entered.promise;
    c.abort();
    gate.resolve();
    expect(await a).toMatchObject({ name: 'AbortError' });
    await expect(b).resolves.toMatchObject({ mime: 'image/png' });
    expect(fetches()).toBe(1);
  });
});
