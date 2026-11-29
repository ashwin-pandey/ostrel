import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { ImageError } from './errors';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const unsupported = () => Object.assign(new Error('this extension runtime has no fetchImage'), { code: 'unsupported' });
const URL_ = 'https://img.example.invalid/p/1.png';

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','http://site.example.invalid/')");
  let n = 0;
  /** The jar writes a file into the shared folder; the adapter reports its app-relative path. */
  jvm.onFetchImage = async () => {
    const path = `jvm-io/img-${++n}.bin`;
    await ports.files.write(path, PNG);
    return { path, mime: 'image/png' };
  };
  return { ports, jvm, core };
}

describe('images for Android extensions go through the JVM (ITT-98 J6.2)', () => {
  it('asks the JVM for the image, moves the file into the cache, checks it, and serves the second load from the cache', async () => {
    const { core, jvm, ports } = await setup();
    const out = await core.images.load({ sourceId: 1, url: URL_ });
    expect(out).toMatchObject({ mime: 'image/png', size: PNG.length });
    expect(jvm.imageCalls).toHaveLength(1);
    expect(jvm.imageCalls[0]).toMatchObject({ pkg: 'com.example.ext', sourceKey: '42', url: URL_, headers: { referer: 'http://site.example.invalid/' } });
    expect(jvm.imageCalls[0]?.callId).toBeTruthy();
    expect(await ports.files.stat('jvm-io/img-1.bin')).toBeNull(); // the file was moved, not copied
    await core.images.load({ sourceId: 1, url: URL_ });
    expect(jvm.imageCalls).toHaveLength(1);
  });

  it('the JVM answer is untrusted: what is not an image is refused and nothing stays in the cache', async () => {
    const { core, jvm, ports } = await setup();
    jvm.onFetchImage = async () => {
      await ports.files.write('jvm-io/bad.bin', new TextEncoder().encode('<html>not an image at all</html>'));
      return { path: 'jvm-io/bad.bin', mime: 'image/png' }; // the claimed type is ignored
    };
    await expect(core.images.load({ sourceId: 1, url: URL_ })).rejects.toBeInstanceOf(ImageError);
    expect((await core.images.usage()).count).toBe(0);
    expect(await ports.files.stat('jvm-io/bad.bin')).toBeNull();
  });

  it('a path that does not exist is an error, not a crash', async () => {
    const { core, jvm } = await setup();
    jvm.onFetchImage = async () => ({ path: 'jvm-io/missing.bin', mime: 'image/png' });
    await expect(core.images.load({ sourceId: 1, url: URL_ })).rejects.toThrow();
  });

  it('the JVM\'s own requests for this image are counted against the call and logged', async () => {
    const { core, jvm, ports } = await setup();
    ports.http.route(() => true, () => ({ status: 200, headers: {}, body: PNG }));
    jvm.onFetchImage = async (req) => {
      const res = await (jvm.networkHandler as NonNullable<typeof jvm.networkHandler>)({ callId: req.callId as string, pkg: req.pkg, method: 'GET', url: 'http://cdn.example.invalid/x.png', headers: {} }, { signal: new AbortController().signal });
      await ports.files.write('jvm-io/viaNet.bin', res.body ?? new Uint8Array());
      return { path: 'jvm-io/viaNet.bin', mime: 'image/png' };
    };
    await core.images.load({ sourceId: 1, url: URL_ });
    expect(await ports.db.query('SELECT domain FROM source_contacted_domain')).toEqual([{ domain: 'cdn.example.invalid' }]);
    // the call is over: its id no longer works
    await expect((jvm.networkHandler as NonNullable<typeof jvm.networkHandler>)({ callId: jvm.imageCalls[0]?.callId as string, pkg: 'com.example.ext', method: 'GET', url: 'http://cdn.example.invalid/x.png', headers: {} }, { signal: new AbortController().signal })).rejects.toThrow(/not running/);
  });

  it('an extension runtime without fetchImage falls back to the gateway (public policy), and is not asked again', async () => {
    const { core, jvm, ports } = await setup();
    jvm.onFetchImage = async () => {
      throw unsupported();
    };
    let seen = 0;
    // like the real adapter: with saveTo the body goes to the file and the response body is empty
    ports.http.route(() => true, async (r) => {
      seen++;
      expect(r.url.scheme).toBe('https');
      await ports.files.write(r.saveTo as string, PNG);
      return { status: 200, headers: {}, body: new Uint8Array() };
    });
    const out = await core.images.load({ sourceId: 1, url: URL_ });
    expect(out.mime).toBe('image/png');
    await core.images.load({ sourceId: 1, url: 'https://img.example.invalid/p/2.png' });
    expect(seen).toBe(2);
    expect(jvm.imageCalls).toHaveLength(1);
    expect(await ports.db.query('SELECT domain FROM source_contacted_domain')).toEqual([{ domain: 'img.example.invalid' }]);
  });
});

describe('large response bodies reach the JVM as a file (J2.3 hand-off)', () => {
  it('a body over 64 KiB is written to app storage and returned as bodyPath; a small one stays inline', async () => {
    const { core, jvm, ports } = await setup();
    const big = new Uint8Array(100 * 1024).fill(7);
    ports.http.route((r) => r.url.pathAndQuery === '/big', () => ({ status: 200, headers: {}, body: big }));
    ports.http.route((r) => r.url.pathAndQuery === '/small', () => ({ status: 200, headers: {}, body: new Uint8Array([1, 2, 3]) }));
    let inline: unknown;
    let file: unknown;
    jvm.onCall = async (c) => {
      const net = jvm.networkHandler as NonNullable<typeof jvm.networkHandler>;
      const s = { signal: new AbortController().signal };
      const a = await net({ callId: c.callId as string, pkg: c.pkg, method: 'GET', url: 'https://a.example.invalid/small', headers: {} }, s);
      const b = await net({ callId: c.callId as string, pkg: c.pkg, method: 'GET', url: 'https://a.example.invalid/big', headers: {} }, s);
      inline = a;
      file = b;
      return { items: [], hasNext: false };
    };
    const advance = (async () => {
      for (let i = 0; i < 20; i++) {
        await ports.clock.advance(1000);
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    await core.sources.invoke(1, 'getPopular', [1]);
    await advance;
    expect((inline as { body?: Uint8Array }).body).toEqual(new Uint8Array([1, 2, 3]));
    expect((inline as { bodyPath?: string }).bodyPath).toBeUndefined();
    const f = file as { body?: Uint8Array; bodyPath?: string };
    expect(f.body === undefined || f.body.length === 0).toBe(true);
    expect(f.bodyPath).toMatch(/^jvm-net\/[A-Za-z0-9_.-]{1,64}$/);
    expect((await ports.files.read(f.bodyPath as string)).length).toBe(100 * 1024);
  });

  it('leftover body files are removed when core starts', async () => {
    const ports = createFakePorts();
    ports.jvm = createFakeJvm('running');
    await ports.files.write('jvm-net/old.bin', new Uint8Array([1]));
    await createCore(ports, { reloadPackages: false });
    expect(await ports.files.list('jvm-net')).toEqual([]);
  });
});

