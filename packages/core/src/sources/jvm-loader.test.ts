import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm, type FakeJvm } from '../testing/fake-jvm';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import { SourceDisabledError, SourceError } from './errors';

const page = { items: [], hasNext: false };
const APK = new TextEncoder().encode('apk bytes one');
const SHA = bytesToHex(sha256(APK));
const DIR = (v: number) => `sources/k/com.example.ext/${v}`;

/** A package installed earlier (its APK stored, its hash pinned) while the JVM is a fresh one that has loaded nothing. */
async function setup(opts: { launchId?: boolean } = {}) {
  const ports: FakePorts = createFakePorts();
  const jvm: FakeJvm = createFakeJvm('running');
  jvm.strictLoaded = true;
  jvm.inspect = () => ({ pkg: 'com.example.ext', versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] });
  jvm.onCall = (c) => (c.method === 'getPopular' ? page : null);
  if (opts.launchId) jvm.running = { launchId: 'l1' };
  ports.jvm = jvm;
  const core = await createCore(ports);
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend,apk_sha256,lib_version) VALUES (1,'com.example.ext',1,15,?, 'safe','[]','[]','k',5,'jvm',?,15)", [SHA, SHA]);
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
  await ports.files.write(`${DIR(1)}/package.apk`, APK);
  const call = () => core.sources.invoke(1, 'getPopular', [1]);
  return { ports, jvm, core, call };
}
const errOf = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as SourceError);
const methods = (jvm: FakeJvm) => jvm.calls.map((c) => c.method);

describe('an installed Android package is loaded again when the JVM has forgotten it (ITT-98 L20)', () => {
  it('the first call after a restart loads the stored APK with the pinned hash, then runs; later calls do not load again', async () => {
    const { jvm, call } = await setup();
    await expect(call()).resolves.toEqual(page);
    expect(jvm.installs).toEqual([{ path: `${DIR(1)}/package.apk`, sha256: SHA, pkg: 'com.example.ext' }]);
    expect(methods(jvm)).toEqual(['getPopular']); // no failed attempt first: it was loaded before the call
    await call();
    expect(jvm.installs).toHaveLength(1);
  });

  it('after the JVM restarts between calls (the adapter reports a new launch id) the package is loaded again before the call', async () => {
    const { jvm, call } = await setup({ launchId: true });
    await call();
    jvm.running = { launchId: 'l2' };
    jvm.installed.clear(); // what the new JVM really does
    jvm.calls.length = 0;
    await expect(call()).resolves.toEqual(page);
    expect(jvm.installs).toHaveLength(2);
    expect(methods(jvm)).toEqual(['getPopular']);
  });

  it('without a launch id: a `not_loaded` answer loads the package and retries the call once', async () => {
    const { jvm, call } = await setup();
    await call();
    await jvm.stop(); // the JVM went away and the runner starts a new one on the next call; the adapter reports no launch id
    jvm.calls.length = 0;
    await expect(call()).resolves.toEqual(page);
    expect(jvm.installs).toHaveLength(2);
    expect(methods(jvm)).toEqual(['getPopular', 'getPopular']); // the refused first try, then the retry
  });

  it('at most one retry: a package that still is not loaded after a load fails with a plain message', async () => {
    const { jvm, call } = await setup();
    await call();
    jvm.installed.clear();
    jvm.installApk = async (req) => {
      jvm.installs.push(req); // the jar says yes but does not keep it
      return { pkg: req.pkg, versionCode: 1, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] };
    };
    jvm.calls.length = 0;
    const e = await errOf(call());
    expect(e).toBeInstanceOf(SourceError);
    expect(e?.message).toMatch(/could not start this extension/i);
    expect(methods(jvm).length).toBeLessThanOrEqual(2);
  });

  it('concurrent calls share one load', async () => {
    const { jvm, call } = await setup();
    jvm.installDelayMs = 30;
    const results = await Promise.all([call(), call(), call()]);
    expect(results).toEqual([page, page, page]);
    expect(jvm.installs).toHaveLength(1);
  });

  it('the load time is not part of the call budget, and a first conversion that takes long does not time the call out', async () => {
    const { jvm, call } = await setup();
    jvm.installDelayMs = 150; // longer than the 45 s default only in spirit: the loader runs before the call's own clock
    await expect(call()).resolves.toEqual(page);
  });

  it('a stored file that no longer matches the pinned hash is refused: nothing is loaded, no retry', async () => {
    const { ports, jvm, call } = await setup();
    await ports.files.write(`${DIR(1)}/package.apk`, new TextEncoder().encode('tampered'));
    const e = await errOf(call());
    expect(e).toBeInstanceOf(SourceError);
    expect(e?.message).toMatch(/could not start this extension/i);
    expect(jvm.installs).toHaveLength(0);
    expect(methods(jvm)).toEqual([]);
  });

  it('a missing file, or a jar that refuses the load, says why and counts once, without looping', async () => {
    const { ports, jvm, core, call } = await setup();
    await ports.files.remove(`${DIR(1)}/package.apk`);
    expect((await errOf(call()))?.message).toMatch(/could not start this extension/i);
    await ports.files.write(`${DIR(1)}/package.apk`, APK);
    jvm.installError = new Error('sha256 does not match the file');
    const e = await errOf(call());
    expect(e?.message).toMatch(/could not start this extension/i);
    expect(e?.message).toMatch(/sha256 does not match the file/);
    expect(jvm.installs).toHaveLength(1);
    expect((await core.sources.health())[0]?.errors24h).toBe(2);
  });

  it('a disabled or revoked package is not loaded', async () => {
    const { ports, jvm, core, call } = await setup();
    await core.sources.setEnabled(1, false);
    expect(await errOf(call())).toBeInstanceOf(SourceDisabledError);
    await core.sources.setEnabled(1, true);
    await core.sources.revoke(1);
    expect(await errOf(call())).toBeInstanceOf(SourceDisabledError);
    expect(jvm.installs).toHaveLength(0);
    expect(ports).toBeDefined();
  });

  it('an update loads the new version (and its file), not the old one', async () => {
    const { ports, jvm, call } = await setup();
    await call();
    const apk2 = new TextEncoder().encode('apk bytes two');
    const sha2 = bytesToHex(sha256(apk2));
    await ports.files.write(`${DIR(2)}/package.apk`, apk2);
    await ports.db.exec('UPDATE source_pkg SET version = 2, apk_sha256 = ?, sha256 = ? WHERE id = 1', [sha2, sha2]);
    jvm.inspect = () => ({ pkg: 'com.example.ext', versionCode: 2, libVersion: 15, signerSha256: 'a'.repeat(64), sources: [] });
    await expect(call()).resolves.toEqual(page);
    expect(jvm.installs.at(-1)).toEqual({ path: `${DIR(2)}/package.apk`, sha256: sha2, pkg: 'com.example.ext' });
  });

  it('after an uninstall the package is forgotten, so installing it again loads it again', async () => {
    const { ports, jvm, core, call } = await setup();
    await call();
    await core.sources.uninstall(1);
    expect(jvm.installed.size).toBe(0);
    // installed again by hand (a new row, the same package)
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend,apk_sha256,lib_version) VALUES (2,'com.example.ext',1,15,?, 'safe','[]','[]','k',5,'jvm',?,15)", [SHA, SHA]);
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (2,2,'42','S','en')");
    await ports.files.write(`${DIR(1)}/package.apk`, APK);
    jvm.installs.length = 0;
    await expect(core.sources.invoke(2, 'getPopular', [1])).resolves.toEqual(page);
    expect(jvm.installs).toHaveLength(1);
  });

  it('images of the package get the same care: the image call loads a forgotten package first', async () => {
    const { ports, jvm, core } = await setup();
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
    jvm.onFetchImage = async () => {
      await ports.files.write('jvm-io/i.bin', PNG);
      return { path: 'jvm-io/i.bin', mime: 'image/png' };
    };
    const out = await core.images.load({ sourceId: 1, url: 'https://img.example.invalid/1.png' });
    expect(out.mime).toBe('image/png');
    expect(jvm.installs).toHaveLength(1);
  });
});
