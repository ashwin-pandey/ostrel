import { SandboxTimeout } from '@ostrel/source-runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCore } from '../core';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';

// A whole call through core with a fake JVM and fake timers: the real invoker, the real JVM runner and the real bridge, and
// time that moves only when the test says so, so a solve of 100 seconds takes no real time (ITT-98 L25, L26).

const page = { items: [{ key: 'a', title: 'A' }], hasNext: false };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const s = (n: number) => n * 1000;

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','S','en')");
  const events: string[] = [];
  core.sources.subscribeCallState((e) => events.push(`${e.sourceId}:${e.state}`));
  /** A call that works for `before` ms, then waits for `solves` (each a number of ms), then works for `after` ms. */
  const script = (before: number, solves: number[], after: number) => {
    jvm.onCall = async (c) => {
      const id = c.callId as string;
      await sleep(before);
      for (const ms of solves) {
        jvm.emitWebView({ kind: 'solve', callId: id, state: 'started' });
        await sleep(ms);
        jvm.emitWebView({ kind: 'solve', callId: id, state: 'ended' });
      }
      await sleep(after);
      return page;
    };
  };
  /** Starts the call, moves virtual time by `ms`, and reports how it ended. */
  const run = async (ms: number) => {
    let outcome: { ok: true; value: unknown } | { ok: false; error: unknown } | undefined;
    const started = Date.now();
    void core.sources.invoke(1, 'getPopular', [1]).then(
      (value) => void (outcome = { ok: true, value, }),
      (error: unknown) => void (outcome = { ok: false, error }),
    );
    await vi.advanceTimersByTimeAsync(ms);
    return { outcome: () => outcome, elapsed: () => Date.now() - started };
  };
  return { ports, jvm, core, events, script, run };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('a challenge solve that is longer than the call budget finishes normally (ITT-98 L26)', () => {
  it('a solve of 100 s in a call with a 45 s budget: 10 s of work before it and 20 s after it, in 130 s of real time', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(10), [s(100)], s(20));
    const r = await t.run(s(129));
    expect(r.outcome()).toBeUndefined(); // still running at 129 s: the solve did not use up the budget
    await vi.advanceTimersByTimeAsync(s(2));
    expect(r.outcome()).toMatchObject({ ok: true, value: page });
    expect(r.elapsed()).toBeGreaterThanOrEqual(s(130));
    expect(t.events).toEqual(['1:verifying', '1:working']);
  });

  it('the same call without a solve is cut off at 45 s as before', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(60), [], 0);
    const r = await t.run(s(46));
    const out = r.outcome();
    expect(out?.ok).toBe(false);
    expect((out as { error: unknown }).error).toBeInstanceOf(SandboxTimeout);
  });

  it('only the work counts: a 100 s solve plus 50 s of work still runs out, 45 s of work after it started', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(20), [s(100)], s(50)); // 20 s before + 50 s after = 70 s of work against 45 s
    const r = await t.run(s(100));
    expect(r.outcome()).toBeUndefined(); // 100 s: the solve (20 s to 120 s) is still running
    await vi.advanceTimersByTimeAsync(s(44)); // 144 s: the solve ended at 120 s and 25 s of budget were left, which run out at 145 s
    expect(r.outcome()).toBeUndefined(); // one second too early: the budget is not gone yet
    await vi.advanceTimersByTimeAsync(s(2)); // 146 s
    const out = r.outcome();
    expect(out?.ok).toBe(false);
    expect((out as { error: unknown }).error).toBeInstanceOf(SandboxTimeout);
    expect(String((out as { error: Error }).error.message)).toMatch(/budget/);
  });

  it('two solves of 100 s each are allowed, 200 s of solving in a call with a 45 s budget', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(10), [s(100), s(100)], s(10));
    const r = await t.run(s(221));
    expect(r.outcome()).toMatchObject({ ok: true, value: page });
    expect(t.events).toEqual(['1:verifying', '1:working', '1:verifying', '1:working']);
  });

  it('a solve longer than 120 s ends the call at 120 s of solving, with a message that says what took long', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(5), [s(200)], s(1));
    const r = await t.run(s(124));
    expect(r.outcome()).toBeUndefined(); // 5 s of work, then the solve: its 120 s are not over yet
    await vi.advanceTimersByTimeAsync(s(2)); // 126 s: the cap fired at 125 s
    const out = r.outcome();
    expect(out?.ok).toBe(false);
    expect((out as { error: unknown }).error).toBeInstanceOf(SandboxTimeout);
    expect(String((out as { error: Error }).error.message)).toMatch(/verification/);
    expect(await t.core.sources.verifyingSources()).toEqual([]); // the call ended: the state is cleared
    expect(t.events.at(-1)).toBe('1:working');
  });

  it('revoking the package during the solve ends the call at once, however long the solve would have been', async () => {
    const t = await setup();
    vi.useFakeTimers();
    t.script(s(5), [s(100)], s(1));
    const r = await t.run(s(50)); // 45 s into the solve
    expect(r.outcome()).toBeUndefined();
    await t.core.sources.revoke(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.outcome()?.ok).toBe(false);
    expect(r.elapsed()).toBeLessThan(s(60)); // not at the end of the solve
  });
});
