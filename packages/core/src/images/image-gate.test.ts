import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { SourceError } from '../sources/errors';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const page = { items: [], hasNext: false };
const busy = () => Object.assign(new Error('too many calls at once'), { code: 'busy' });

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','http://www.site.example.invalid/')");
  let running = 0;
  let peak = 0;
  const gates: (() => void)[] = [];
  let n = 0;
  /** Each image call waits until the test lets it finish, so concurrency can be observed. */
  jvm.onFetchImage = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise<void>((resolve) => gates.push(resolve));
    running--;
    const path = `jvm-io/i${++n}.bin`;
    await ports.files.write(path, PNG);
    return { path, mime: 'image/png' };
  };
  const finishOne = async () => {
    for (let i = 0; i < 50 && gates.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
    gates.shift()?.();
  };
  return { ports, jvm, core, peak: () => peak, running: () => running, finishOne };
}
const flush = () => new Promise((r) => setTimeout(r, 10));

describe('image calls of Android extensions are queued, not refused (ITT-98 L21)', () => {
  it('twenty covers at once: at most 3 reach the JVM together, all are served in the end', async () => {
    const { core, peak, running, finishOne } = await setup();
    const loads = Array.from({ length: 20 }, (_, i) => core.images.load({ sourceId: 1, url: `https://img.example.invalid/${i}.png` }));
    await flush();
    expect(running()).toBe(3);
    for (let i = 0; i < 20; i++) await finishOne();
    const done = await Promise.all(loads);
    expect(done).toHaveLength(20);
    expect(peak()).toBe(3);
  });

  it('a source call is not starved by a queue of covers', async () => {
    const { core, jvm, finishOne } = await setup();
    jvm.onCall = () => page;
    const loads = Array.from({ length: 30 }, (_, i) => core.images.load({ sourceId: 1, url: `https://img.example.invalid/${i}.png` }).catch(() => undefined));
    await flush();
    await expect(core.sources.invoke(1, 'getPopular', [1])).resolves.toEqual(page); // runs while 3 images hold their places
    for (let i = 0; i < 30; i++) await finishOne();
    await Promise.all(loads);
  });

  it('a cover that scrolls out of view is cancelled while it waits: the JVM never sees it', async () => {
    const { core, jvm, finishOne } = await setup();
    const first = Array.from({ length: 3 }, (_, i) => core.images.load({ sourceId: 1, url: `https://img.example.invalid/f${i}.png` }));
    await flush();
    const c = new AbortController();
    const waiting = core.images.load({ sourceId: 1, url: 'https://img.example.invalid/late.png' }, c.signal);
    await flush();
    c.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    for (let i = 0; i < 3; i++) await finishOne();
    await Promise.all(first);
    expect(jvm.imageCalls.map((r) => r.url)).not.toContain('https://img.example.invalid/late.png');
  });

  it('cached covers never touch the JVM, even when the queue is full', async () => {
    const { core, jvm, finishOne } = await setup();
    const one = core.images.load({ sourceId: 1, url: 'https://img.example.invalid/cached.png' });
    await finishOne();
    await one;
    const before = jvm.imageCalls.length;
    const flood = Array.from({ length: 10 }, (_, i) => core.images.load({ sourceId: 1, url: `https://img.example.invalid/x${i}.png` }).catch(() => undefined));
    await flush();
    await expect(core.images.load({ sourceId: 1, url: 'https://img.example.invalid/cached.png' })).resolves.toMatchObject({ mime: 'image/png' });
    expect(jvm.imageCalls.length).toBe(before + 3); // only the three that were let in
    for (let i = 0; i < 10; i++) await finishOne();
    await Promise.all(flood);
  });

  it('a jar that still answers busy is retried quietly, and failing covers do not count against the extension or turn the JVM path off', async () => {
    const { core, jvm, ports } = await setup();
    let tries = 0;
    jvm.onFetchImage = async () => {
      if (++tries <= 2) throw busy();
      await ports.files.write('jvm-io/ok.bin', PNG);
      return { path: 'jvm-io/ok.bin', mime: 'image/png' };
    };
    const advance = (async () => {
      for (let i = 0; i < 30; i++) {
        await ports.clock.advance(500);
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    await expect(core.images.load({ sourceId: 1, url: 'https://img.example.invalid/a.png' })).resolves.toMatchObject({ mime: 'image/png' });
    await advance;
    expect(tries).toBe(3);
    // a cover that keeps failing
    jvm.onFetchImage = async () => {
      throw new Error('IOException: connection reset');
    };
    for (let i = 0; i < 3; i++) await core.images.load({ sourceId: 1, url: `https://img.example.invalid/bad${i}.png` }).catch(() => undefined);
    expect((await core.sources.health())[0]?.errors24h).toBe(0);
    jvm.onFetchImage = async () => {
      await ports.files.write('jvm-io/fine.bin', PNG);
      return { path: 'jvm-io/fine.bin', mime: 'image/png' };
    };
    const before = jvm.imageCalls.length;
    await expect(core.images.load({ sourceId: 1, url: 'https://img.example.invalid/fine.png' })).resolves.toMatchObject({ mime: 'image/png' });
    expect(jvm.imageCalls.length).toBe(before + 1); // still goes through the JVM
  });
});

describe('a busy runtime is not the extension\'s fault (ITT-98 L21)', () => {
  it('a source call answered busy is retried, and if it stays busy it fails as BUSY without counting', async () => {
    const { ports, jvm, core } = await setup();
    jvm.onCall = () => {
      throw busy();
    };
    const run = core.sources.invoke(1, 'getPopular', [1]).then(() => null, (e: unknown) => e as SourceError);
    let done = false;
    void run.then(() => (done = true));
    while (!done) {
      await ports.clock.advance(500);
      await new Promise((r) => setTimeout(r, 1));
    }
    const e = await run;
    expect(e).toBeInstanceOf(SourceError);
    expect(e?.code).toBe('BUSY');
    expect(e?.message).toMatch(/busy/i);
    expect((await core.sources.health())[0]?.errors24h).toBe(0);
    expect(jvm.calls.length).toBeGreaterThan(1); // retried before giving up
    expect(jvm.calls.length).toBeLessThanOrEqual(4);
  });

  it('a source call that is answered busy once and then succeeds just succeeds', async () => {
    const { ports, jvm, core } = await setup();
    let n = 0;
    jvm.onCall = () => {
      if (++n === 1) throw busy();
      return page;
    };
    const run = core.sources.invoke(1, 'getPopular', [1]);
    let done = false;
    void run.then(() => (done = true), () => (done = true));
    while (!done) {
      await ports.clock.advance(500);
      await new Promise((r) => setTimeout(r, 1));
    }
    await expect(run).resolves.toEqual(page);
    expect((await core.sources.health())[0]?.errors24h).toBe(0);
  });
});
