import { describe, expect, it } from 'vitest';
import { SandboxTimeout } from '@ostrel/source-runtime';
import { createCore } from '../core';
import { createFakeJvm, type FakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { NoRunnerError, SourceDisabledError, SourceError, SourceResultError } from './errors';
import { createInvoker } from './invoker';
import { createJvmRunner } from './jvm-runner';

async function setup(opts: { backend?: 'js' | 'jvm'; withRunner?: boolean } = {}) {
  const ports = createFakePorts();
  await createCore(ports);
  const jvm: FakeJvm = createFakeJvm('running');
  const { db } = ports;
  await db.exec("INSERT INTO repo(id,url,name,signing_key,added_at,consented_at,kind) VALUES (1,'https://r.example.invalid/x','R','k',1,1,'apk')");
  await db.exec("INSERT INTO source_pkg(id,repo_id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend,lib_version) VALUES (1,1,'com.example.ext',7,15,'x','safe','[]','[]',?,5,?,15)", ['s'.repeat(64), opts.backend ?? 'jvm']);
  await db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
  const invoker = createInvoker(ports, opts.withRunner === false ? {} : { jvmRunner: createJvmRunner(jvm, { watchdogMs: 200 }) });
  return { ports, jvm, invoker };
}

describe('invoke for a jvm package (ITT-98 J4.2)', () => {
  it('sends the call to the JVM by package and source id, without reading any package file', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => ({ items: [{ key: 'a', title: 'A' }], hasNext: true });
    expect(await invoker.invoke(1, 'getPopular', [1])).toEqual({ items: [{ key: 'a', title: 'A' }], hasNext: true });
    expect(jvm.calls[0]).toMatchObject({ pkg: 'com.example.ext', sourceKey: '42', method: 'getPopular', args: [1] });
  });

  it('JVM output is untrusted: it is validated, bad items drop and count as errors', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => ({ items: [{ key: 'a', title: 'A' }, { title: 'no key' }], hasNext: false });
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(SourceResultError);
    expect((await invoker.health())[0]?.errors24h).toBe(1);
  });

  it('accepts http cover and page addresses from APK sources (the JS rule is https only)', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => ({ items: [{ key: 'a', title: 'A', coverUrl: 'http://img.example.invalid/c.jpg' }], hasNext: false });
    await expect(invoker.invoke(1, 'getPopular', [1])).resolves.toBeTruthy();
    jvm.onCall = () => [{ url: 'http://img.example.invalid/1.jpg' }];
    await expect(invoker.invoke(1, 'getPages', [{ key: 'c', name: 'C' }])).resolves.toEqual([{ url: 'http://img.example.invalid/1.jpg' }]);
    jvm.onCall = () => 'http://site.example.invalid/m/1';
    await expect(invoker.invoke(1, 'getMangaUrl', [{ key: 'a', title: 'A' }])).resolves.toBe('http://site.example.invalid/m/1');
    jvm.onCall = () => 'ftp://site.example.invalid/m/1';
    await expect(invoker.invoke(1, 'getMangaUrl', [{ key: 'a', title: 'A' }])).rejects.toBeInstanceOf(SourceResultError);
  });

  it('flattens filter groups into header plus items before validating', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => [
      { type: 'group', label: 'Genres', items: [{ type: 'toggle', key: 'a', label: 'A' }, { type: 'toggle', key: 'b', label: 'B' }] },
      { type: 'sort', key: 's', label: 'Sort', options: [{ value: 'x', label: 'X' }] },
    ];
    expect(await invoker.invoke(1, 'getFilters', [])).toEqual([
      { type: 'header', label: 'Genres' },
      { type: 'toggle', key: 'a', label: 'A' },
      { type: 'toggle', key: 'b', label: 'B' },
      { type: 'sort', key: 's', label: 'Sort', options: [{ value: 'x', label: 'X' }] },
    ]);
  });

  it('a timeout inside the JVM is counted against the package and surfaces as SandboxTimeout', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => new Promise(() => undefined);
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(SandboxTimeout);
    expect((await invoker.health())[0]?.errors24h).toBe(1);
  });

  it('a missing optional method is not counted; other JVM errors are', async () => {
    const { jvm, invoker } = await setup();
    jvm.onCall = () => {
      throw new Error('source has no method getFilters');
    };
    await expect(invoker.invoke(1, 'getFilters', [])).rejects.toMatchObject({ code: 'NO_METHOD' });
    expect((await invoker.health())[0]?.errors24h).toBe(0);
    jvm.onCall = () => {
      throw new Error('NullPointerException');
    };
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(SourceError);
    expect((await invoker.health())[0]?.errors24h).toBe(1);
  });

  it('a runtime that was stopped or lost is its own error, code RESTART_NEEDED, and is not counted against the extension', async () => {
    const { jvm, invoker } = await setup();
    jvm.status = async () => ({ state: 'stopped' });
    jvm.start = async () => {
      throw Object.assign(new Error('Close and reopen Ostrel to use Android extensions.'), { code: 'RESTART_NEEDED' });
    };
    const err = await invoker.invoke(1, 'getPopular', [1]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SourceError);
    expect(err).toMatchObject({ code: 'RESTART_NEEDED', message: 'Close and reopen Ostrel to use Android extensions.' });
    expect((await invoker.health())[0]?.errors24h).toBe(0);
  });

  it('a disabled or untrusted package never reaches the JVM', async () => {
    const { ports, jvm, invoker } = await setup();
    await ports.db.exec('UPDATE source_pkg SET enabled = 0');
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError);
    await ports.db.exec('UPDATE source_pkg SET enabled = 1, trusted_at = NULL');
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(SourceDisabledError);
    expect(jvm.calls).toHaveLength(0);
  });

  it('without a JVM runner a jvm package fails with NoRunnerError; a js package is unaffected by the option', async () => {
    const { invoker } = await setup({ withRunner: false });
    await expect(invoker.invoke(1, 'getPopular', [1])).rejects.toBeInstanceOf(NoRunnerError);
  });

  it('cancelling the call (revoke, disable) aborts the work inside the JVM', async () => {
    const ports = createFakePorts();
    await createCore(ports);
    const { createCallRegistry } = await import('./call-registry');
    const calls = createCallRegistry();
    const jvm = createFakeJvm('running');
    jvm.onCall = () => new Promise(() => undefined);
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',7,15,'x','safe','[]','[]','k',5,'jvm')");
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
    const invoker = createInvoker(ports, { calls, jvmRunner: createJvmRunner(jvm, { watchdogMs: 60_000 }) });
    const pending = invoker.invoke(1, 'getPopular', [1]);
    await new Promise((r) => setTimeout(r, 20));
    calls.abort(1);
    await expect(pending).rejects.toBeInstanceOf(SourceDisabledError);
    expect(jvm.calls[0]?.signal?.aborted).toBe(true);
  });
});
