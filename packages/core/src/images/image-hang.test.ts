import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { ImageError } from './errors';

// An image fetch that never answers used to keep its place for ever: the retry joined the same stuck fetch, the three image
// places in the JVM gate stayed taken, and every later image waited too, until the app was restarted (ITT-98).
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const url = (n: number) => `https://img.example.invalid/p/${n}.png`;
const never = () => new Promise<never>(() => undefined);

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',1,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','http://site.example.invalid/')");
  let n = 0;
  const works = async () => {
    const path = `jvm-io/img-${++n}.bin`;
    await ports.files.write(path, PNG);
    return { path, mime: 'image/png' as const };
  };
  jvm.onFetchImage = works;
  return { ports, jvm, core, works };
}
/** Real turns of the event loop: the fetch has database and file steps before it reaches the JVM. */
const turns = async (n = 30) => {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};
const calls = async (jvm: { imageCalls: unknown[] }, n: number) => {
  for (let i = 0; i < 400 && jvm.imageCalls.length < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};
const settle = async (ports: { clock: { advance(ms: number): Promise<void> } }, ms: number) => {
  await ports.clock.advance(ms);
  await turns(10);
};

describe('an image fetch that hangs does not block anything for ever', () => {
  it('a fetch that never answers ends with a timeout error after 60 s, and the next load starts a fresh fetch that works', async () => {
    const { ports, jvm, core, works } = await setup();
    jvm.onFetchImage = never;
    const first = core.images.load({ sourceId: 1, url: url(1) });
    const outcome = first.then(() => 'ok', (e: unknown) => e);
    await calls(jvm, 1);
    await settle(ports, 59_000);
    expect(jvm.imageCalls).toHaveLength(1);
    await settle(ports, 2_000);
    const err = await outcome;
    expect(err).toBeInstanceOf(ImageError);
    expect((err as ImageError).code).toBe('TIMEOUT');
    jvm.onFetchImage = works;
    await expect(core.images.load({ sourceId: 1, url: url(1) })).resolves.toMatchObject({ mime: 'image/png' });
    expect(jvm.imageCalls).toHaveLength(2);
  });

  it('a retry (fresh) does not join a fetch that is still stuck: it abandons it and starts again', async () => {
    const { ports, jvm, core, works } = await setup();
    jvm.onFetchImage = never;
    const stuck = core.images.load({ sourceId: 1, url: url(1) }).then(() => 'ok', (e: unknown) => e);
    await calls(jvm, 1);
    await settle(ports, 5_000);
    jvm.onFetchImage = works;
    await expect(core.images.load({ sourceId: 1, url: url(1), fresh: true })).resolves.toMatchObject({ mime: 'image/png' });
    expect(jvm.imageCalls).toHaveLength(2);
    expect((await stuck) as Error).toMatchObject({ name: 'AbortError' }); // the abandoned one ends instead of hanging
  });

  it('a load that is not a retry still shares the fetch that is already running', async () => {
    const { jvm, core, ports } = await setup();
    let release: (() => void) | undefined;
    jvm.onFetchImage = () => new Promise((resolve) => (release = () => resolve({ path: 'jvm-io/x.bin', mime: 'image/png' })));
    await ports.files.write('jvm-io/x.bin', PNG);
    const a = core.images.load({ sourceId: 1, url: url(1) });
    const b = core.images.load({ sourceId: 1, url: url(1) });
    await calls(jvm, 1);
    await turns(10);
    release?.();
    await Promise.all([a, b]);
    expect(jvm.imageCalls).toHaveLength(1);
  });

  it('cancelled fetches that never answer give their place in the JVM back, so later images still load', async () => {
    const { jvm, core, works } = await setup();
    jvm.onFetchImage = never;
    const controllers = [1, 2, 3].map(() => new AbortController());
    const stuck = controllers.map((c, i) => core.images.load({ sourceId: 1, url: url(i + 1) }, c.signal).then(() => 'ok', (e: unknown) => e));
    await calls(jvm, 3);
    expect(jvm.imageCalls).toHaveLength(3); // all three places of the gate are taken by fetches that never answer
    controllers.forEach((c) => c.abort());
    await Promise.all(stuck);
    jvm.onFetchImage = works;
    await expect(core.images.load({ sourceId: 1, url: url(9) })).resolves.toMatchObject({ mime: 'image/png' });
  });
});
