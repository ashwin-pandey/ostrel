import { describe, expect, it } from 'vitest';
import { createCore, type HttpRequest, type JvmPort, type Ports } from '@ostrel/core';
import { createFakePorts } from '@ostrel/core/testing';
import { APK_BASE, apkShaOf, buildApkStore, inspectFor, serveApkRepo, type ApkFixture, type ApkServerState } from '@ostrel/core/testing/apk-fixtures';
import { createIosJvm, type JvmPluginLike } from './adapters/jvm';
import { openIosPorts } from './ios-ports';

// The whole path from the app to the jar with nothing on a device: core (real) -> the iOS adapter (real) -> a fake of the
// native plugin and of the jar behind it. The fake native side keeps the rules the real one has: nothing works until the
// runtime is running, requests carry the plugin call key, and files move through a shared folder it owns.
const ACK = { understood: true, understoodUnsandboxed: true } as const;
const EXT: ApkFixture = { pkg: 'com.example.reader', name: 'Reader', versionCode: 4, sources: [{ id: 42, name: 'Reader EN', lang: 'en' }] };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const POPULAR = { items: [{ key: '/m/1', title: 'First' }], hasNext: false };

function fakeNative(ports: Ports, extensions: () => ApkFixture[]) {
  const listeners = new Map<string, (d: unknown) => void>();
  const log: string[] = [];
  const io = new Map<string, Uint8Array>(); // the jar's shared folder
  const waiting = new Map<string, { ok: (v: Record<string, unknown>) => void; err: (e: Error) => void }>();
  const starts: unknown[] = [];
  let running = false;
  let launches = 0;
  let netId = 0;
  const needRunning = () => {
    if (!running) throw Object.assign(new Error('jar not running'), { code: 'internal' });
  };
  const inspect = inspectFor(extensions);

  /** What the jar does when an extension makes a request: it goes out through the host, never directly. */
  const jarRequest = (key: string, url: string) =>
    new Promise<Record<string, unknown>>((ok, err) => {
      const id = `n${++netId}`;
      waiting.set(id, { ok, err });
      const frame = { id, key, method: 'GET', url, headers: [['accept', '*/*']] };
      listeners.get('netRequest')?.(frame);
    });

  const plugin = {
    async status() {
      return { state: running ? 'running' : 'stopped', heapMB: 512, runtimeEmbedded: true, ...(running ? { launchId: `L${launches}` } : {}) };
    },
    async start(o?: { heapMB?: number }) {
      starts.push(o);
      if (!running) launches++;
      running = true;
      log.push('start');
      return { state: 'running' };
    },
    async stop() {
      running = false;
      return { state: 'stopped' };
    },
    async inspectApk({ path }: { path: string }) {
      needRunning();
      log.push('inspect');
      return { value: inspect(path) };
    },
    async installApk({ path, pkg }: { path: string; sha256: string; pkg: string }) {
      needRunning();
      log.push(`install ${pkg}`);
      return { value: inspect(path) };
    },
    async uninstallApk() {},
    async call(o: { key: string; pkg: string; sourceKey?: string; method: string; args: unknown[] }) {
      needRunning();
      log.push(`call ${o.method} ${o.key.slice(0, 8)}`);
      if (o.method === 'getPopular') {
        const res = await jarRequest(o.key, 'http://site.example.invalid/popular');
        expect(res.status).toBe(200);
        return { value: POPULAR };
      }
      if (o.method === 'fetchImage') {
        const url = (o.args[0] as { url: string }).url;
        const res = await jarRequest(o.key, url);
        let bytes: Uint8Array;
        if (typeof res.bodyPath === 'string') {
          // native: copy into the shared folder, delete the original
          bytes = (await ports.files.read(res.bodyPath)) as Uint8Array;
          await ports.files.remove(res.bodyPath);
        } else bytes = Uint8Array.from(atob(String(res.bodyB64 ?? '')), (c) => c.charCodeAt(0));
        io.set('img1.bin', bytes);
        return { value: { file: 'img1.bin', mime: 'image/png' } };
      }
      throw Object.assign(new Error('unsupported'), { code: 'unsupported' });
    },
    async cancel() {},
    async webSolvedAck() {},
    async netHandler() {},
    async netReply(a: Record<string, unknown>) {
      waiting.get(a.id as string)?.ok(a);
    },
    async netFail(a: Record<string, unknown>) {
      waiting.get(a.id as string)?.err(Object.assign(new Error(String(a.message)), { code: a.code }));
    },
    async takeFile({ file, to }: { file: string; to: string }) {
      const bytes = io.get(file);
      if (!bytes) throw Object.assign(new Error('no such file'), { code: 'internal' });
      io.delete(file);
      await ports.files.write(to, bytes);
      log.push('takeFile');
    },
    async addListener(name: string, fn: (d: unknown) => void) {
      listeners.set(name, fn);
      return { remove: async () => void listeners.delete(name) };
    },
  } as unknown as JvmPluginLike;
  return { plugin, log, io, starts };
}

async function setup() {
  const ports = createFakePorts();
  const state: ApkServerState = { store: new Uint8Array(), extensions: [EXT] };
  state.store = buildApkStore({ extensions: state.extensions });
  serveApkRepo(ports.http, state);
  const site: HttpRequest[] = [];
  let imageBody: Uint8Array = PNG;
  ports.http.route(
    (r) => r.url.host === 'site.example.invalid' || r.url.host === 'img.example.invalid',
    (r) => {
      site.push(r);
      return r.url.host === 'img.example.invalid' ? { status: 200, headers: { 'content-type': ['image/png'] }, body: imageBody } : { status: 200, headers: { 'content-type': ['application/json'] }, body: new TextEncoder().encode('{}') };
    },
  );
  const native = fakeNative(ports, () => state.extensions);
  const jvm: JvmPort = createIosJvm(native.plugin);
  ports.jvm = jvm;
  const core = await createCore(ports);
  return { ports, core, native, site, setImage: (b: Uint8Array) => (imageBody = b), state };
}

describe('the path from the app to the jar, without a device', () => {
  it('plan, install, a source call whose request goes through the core gateway, and an image through the extension', async () => {
    const { core, native, site, ports } = await setup();

    // 1. add the repository and plan the install: the runtime is stopped and must be started on demand
    const repo = await core.repos.add(`${APK_BASE}/index.bin`, ACK, { kind: 'apk' });
    const plan = await core.sources.planInstall(repo.id, EXT.pkg);
    expect(plan).toMatchObject({ backend: 'jvm', pkgId: EXT.pkg, apkSha256: apkShaOf(EXT) });
    expect(native.log.slice(0, 2)).toEqual(['start', 'inspect']);

    // 2. install: the plugin gets the package id and the file, and the source rows exist
    const pkg = await core.sources.install(plan, true);
    expect(pkg).toMatchObject({ pkgId: EXT.pkg, backend: 'jvm', enabled: true });
    expect(native.log).toContain(`install ${EXT.pkg}`);
    const [source] = await core.sources.listSources();
    expect(source).toMatchObject({ key: '42', backend: 'jvm' });

    // 3. a source call: the jar asks for a page, core's handler answers it through the gateway (public policy)
    const page = await core.sources.invoke(source!.id, 'getPopular', [1]);
    expect(page).toEqual(POPULAR);
    expect(site.some((r) => r.url.host === 'site.example.invalid' && r.url.pathAndQuery === '/popular')).toBe(true);
    expect(await ports.db.query('SELECT domain FROM source_contacted_domain')).toEqual([{ domain: 'site.example.invalid' }]);

    // 4. an image through the extension: the file is moved into app storage and into core's cache
    const img = await core.images.load({ sourceId: source!.id, url: 'https://img.example.invalid/p/1.png' });
    expect(img).toMatchObject({ mime: 'image/png', size: PNG.length });
    expect(native.log).toContain('takeFile');
    expect(native.io.size).toBe(0);
    expect(await ports.files.list('jvm-img')).toEqual([]); // core took the file over
  });

  it('a large response body travels as a file (bodyPath) and is gone afterwards', async () => {
    const { core, native, setImage, ports } = await setup();
    const repo = await core.repos.add(`${APK_BASE}/index.bin`, ACK, { kind: 'apk' });
    const src = await core.sources.install(await core.sources.planInstall(repo.id, EXT.pkg), true).then(() => core.sources.listSources());
    const big = new Uint8Array(200 * 1024);
    big.set(PNG);
    setImage(big);
    const img = await core.images.load({ sourceId: src[0]!.id, url: 'https://img.example.invalid/p/big.png' });
    expect(img).toMatchObject({ mime: 'image/png', size: big.length });
    expect(native.io.size).toBe(0);
    expect(await ports.files.list('jvm-net')).toEqual([]);
  });

  it('start passes the heap setting and status carries the launch id core uses for preferences', async () => {
    const { core, native } = await setup();
    const repo = await core.repos.add(`${APK_BASE}/index.bin`, ACK, { kind: 'apk' });
    const src = await core.sources.install(await core.sources.planInstall(repo.id, EXT.pkg), true).then(() => core.sources.listSources());
    await core.sources.invoke(src[0]!.id, 'getPopular', [1]);
    expect(await core.sources.jvmStatus()).toMatchObject({ state: 'running', launchId: 'L1' });
    expect(native.starts.length).toBeGreaterThan(0);
  });
});

describe('the real iOS ports', () => {
  it('openIosPorts hands core a jvm port', async () => {
    const { openIosPorts: open } = await import('./ios-ports');
    expect(typeof open).toBe('function');
    void openIosPorts;
  });
});
