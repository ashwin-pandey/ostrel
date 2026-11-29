import { SandboxError, SandboxTimeout } from '@ostrel/source-runtime';
import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import type { SourceCallState } from '../core-api';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { SourceDisabledError } from './errors';
import { createJvmRunner } from './jvm-runner';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const req = (callId: string, signal?: AbortSignal) => ({ kind: 'jvm' as const, pkg: 'com.example.ext', callId, method: 'getPopular', args: [1], ...(signal ? { signal } : {}) });
const solve = (jvm: ReturnType<typeof createFakeJvm>, callId: string, state: 'started' | 'ended') => jvm.emitWebView({ kind: 'solve', callId, state });

describe('a challenge solve does not count against the call clock (ITT-98 L25)', () => {
  it('without a solve the budget still ends a slow call', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = () => wait(200);
    await expect(createJvmRunner(jvm, { watchdogMs: 60 }).call(req('c1'))).rejects.toThrow(SandboxTimeout);
  });

  it('the clock stands still while the host solves: 150 ms of solving does not use up a 60 ms budget', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = async (c) => {
      await wait(10);
      solve(jvm, c.callId as string, 'started');
      await wait(150);
      solve(jvm, c.callId as string, 'ended');
      await wait(10);
      return 'done';
    };
    await expect(createJvmRunner(jvm, { watchdogMs: 60, solveMs: 1000 }).call(req('c1'))).resolves.toBe('done');
  });

  it('the work around the solve still counts: it runs out after the solve when the rest is too slow, not at the first deadline', async () => {
    const jvm = createFakeJvm('running');
    const t0 = Date.now();
    jvm.onCall = async (c) => {
      await wait(40);
      solve(jvm, c.callId as string, 'started');
      await wait(120);
      solve(jvm, c.callId as string, 'ended');
      return new Promise(() => undefined); // then it hangs: 20 ms of the budget are left
    };
    await expect(createJvmRunner(jvm, { watchdogMs: 60, solveMs: 1000 }).call(req('c1'))).rejects.toThrow(SandboxTimeout);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150); // not at 60 ms
  });

  it('a solve has its own cap: one that lasts too long ends the call, and the JVM is told to stop', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = (c) => {
      solve(jvm, c.callId as string, 'started');
      return new Promise(() => undefined);
    };
    const e = await createJvmRunner(jvm, { watchdogMs: 1000, solveMs: 80 }).call(req('c1')).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(SandboxTimeout);
    expect((e as Error).message).toMatch(/verif/i);
    expect(jvm.calls[0]?.signal?.aborted).toBe(true);
  });

  it('two solves per call stop the clock; a third does not', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = async (c) => {
      const id = c.callId as string;
      for (let i = 0; i < 2; i++) {
        solve(jvm, id, 'started');
        await wait(70);
        solve(jvm, id, 'ended');
      }
      solve(jvm, id, 'started'); // the third: the clock keeps running
      await wait(300);
      return 'done';
    };
    await expect(createJvmRunner(jvm, { watchdogMs: 100, solveMs: 1000 }).call(req('c1'))).rejects.toThrow(SandboxTimeout);
  });

  it('an abort during a solve ends the call at once, not after the solve cap', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = (c) => {
      solve(jvm, c.callId as string, 'started');
      return new Promise(() => undefined);
    };
    const controller = new AbortController();
    const started = Date.now();
    const pending = createJvmRunner(jvm, { watchdogMs: 1000, solveMs: 5000 }).call(req('c1', controller.signal)).catch((x: unknown) => x);
    await wait(30);
    controller.abort();
    const e = await pending;
    expect(e).toBeInstanceOf(SandboxError);
    expect(Date.now() - started).toBeLessThan(500);
    expect(jvm.calls[0]?.signal?.aborted).toBe(true);
  });

  it('solve events of another call change nothing, and the clock of a call that is not solving keeps running', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = async () => {
      solve(jvm, 'someone-else', 'started');
      await wait(200);
      return 'done';
    };
    await expect(createJvmRunner(jvm, { watchdogMs: 60 }).call(req('c1'))).rejects.toThrow(SandboxTimeout);
  });
});

describe('the call state the UI can read (ITT-98 L25)', () => {
  async function setup() {
    const ports = createFakePorts();
    const jvm = createFakeJvm('running');
    ports.jvm = jvm;
    const core = await createCore(ports, { reloadPackages: false });
    await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
    await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en'),(2,1,'43','T','en')");
    const events: SourceCallState[] = [];
    const off = core.sources.subscribeCallState((e) => events.push(e));
    return { ports, jvm, core, events, off };
  }
  const page = { items: [], hasNext: false };

  it('a source in a solve is reported as verifying and then as working again; verifyingSources lists it meanwhile', async () => {
    const { jvm, core, events } = await setup();
    let release: (() => void) | undefined;
    jvm.onCall = async (c) => {
      solve(jvm, c.callId as string, 'started');
      await new Promise<void>((r) => (release = r));
      solve(jvm, c.callId as string, 'ended');
      return page;
    };
    const run = core.sources.invoke(1, 'getPopular', [1]);
    await wait(20);
    expect(await core.sources.verifyingSources()).toEqual([1]);
    expect(events).toEqual([{ sourceId: 1, state: 'verifying' }]);
    release?.();
    await run;
    expect(await core.sources.verifyingSources()).toEqual([]);
    expect(events).toEqual([{ sourceId: 1, state: 'verifying' }, { sourceId: 1, state: 'working' }]);
  });

  it('a call that ends while verifying (no `ended` event) clears the state, and an unsubscribed listener hears nothing more', async () => {
    const { jvm, core, events, off } = await setup();
    jvm.onCall = (c) => {
      solve(jvm, c.callId as string, 'started');
      throw new Error('the site did not answer');
    };
    await core.sources.invoke(1, 'getPopular', [1]).catch(() => undefined);
    expect(await core.sources.verifyingSources()).toEqual([]);
    expect(events.at(-1)).toEqual({ sourceId: 1, state: 'working' });
    off();
    const heard = events.length;
    jvm.onCall = async (c) => {
      solve(jvm, c.callId as string, 'started');
      solve(jvm, c.callId as string, 'ended');
      return page;
    };
    await core.sources.invoke(1, 'getPopular', [1]);
    expect(events.length).toBe(heard);
  });

  it('two calls of one source count as one state; two sources are told apart', async () => {
    const { jvm, core, events } = await setup();
    const releases: (() => void)[] = [];
    jvm.onCall = async (c) => {
      solve(jvm, c.callId as string, 'started');
      await new Promise<void>((r) => releases.push(r));
      solve(jvm, c.callId as string, 'ended');
      return page;
    };
    const a = core.sources.invoke(1, 'getPopular', [1]);
    const b = core.sources.invoke(1, 'getLatest', [1]);
    const c = core.sources.invoke(2, 'getPopular', [1]);
    await wait(30);
    expect((await core.sources.verifyingSources()).sort()).toEqual([1, 2]);
    expect(events.filter((e) => e.state === 'verifying')).toHaveLength(2); // source 1 once, source 2 once
    releases[0]?.();
    await wait(10);
    expect((await core.sources.verifyingSources()).sort()).toEqual([1, 2]); // the other call of source 1 is still verifying
    releases.forEach((r) => r());
    await Promise.all([a, b, c]);
    expect(await core.sources.verifyingSources()).toEqual([]);
  });

  it('revoking the package cancels a call that is verifying', async () => {
    const { jvm, core } = await setup();
    jvm.onCall = (c) => {
      solve(jvm, c.callId as string, 'started');
      return new Promise(() => undefined);
    };
    const run = core.sources.invoke(1, 'getPopular', [1]).catch((e: unknown) => e);
    await wait(20);
    await core.sources.revoke(1);
    expect(await run).toBeInstanceOf(SourceDisabledError);
    expect(await core.sources.verifyingSources()).toEqual([]);
  });
});
