import { describe, expect, it } from 'vitest';
import { SandboxError, SandboxTimeout } from '@ostrel/source-runtime';
import { createFakeJvm } from '../testing/fake-jvm';
import { createJvmRunner } from './jvm-runner';

const req = { kind: 'jvm' as const, pkg: 'com.example.ext', sourceKey: '42', method: 'getPopular', args: [1] };
const never = () => new Promise<never>(() => undefined);

describe('createJvmRunner (ITT-98 J4.1)', () => {
  it('starts a stopped JVM once, passes the call through and returns the value', async () => {
    const jvm = createFakeJvm('stopped');
    jvm.onCall = () => ({ items: [], hasNext: false });
    const runner = createJvmRunner(jvm);
    expect(await runner.call(req)).toEqual({ items: [], hasNext: false });
    await runner.call(req);
    expect(jvm.starts).toBe(1);
    expect(jvm.calls[0]).toMatchObject({ pkg: 'com.example.ext', sourceKey: '42', method: 'getPopular', args: [1] });
  });

  it('refuses a JavaScript call and a missing JVM with a SandboxError, and starts nothing', async () => {
    const jvm = createFakeJvm('stopped');
    const runner = createJvmRunner(jvm);
    await expect(runner.call({ code: 'export default {}', method: 'getPopular', args: [], host: {} })).rejects.toThrow(SandboxError);
    expect(jvm.starts).toBe(0);
    const gone = createFakeJvm('unavailable');
    await expect(createJvmRunner(gone).call(req)).rejects.toThrow(SandboxError);
    expect(gone.calls).toHaveLength(0);
  });

  it('has its own wall-clock timeout: SandboxTimeout, and the JVM call is told to stop', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = never;
    const runner = createJvmRunner(jvm, { watchdogMs: 30 });
    await expect(runner.call(req)).rejects.toThrow(SandboxTimeout);
    expect(jvm.calls[0]?.signal?.aborted).toBe(true);
    expect(jvm.calls[0]?.budgetMs).toBe(30);
  });

  it('budgetMs on the request overrides the default', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = never;
    const runner = createJvmRunner(jvm, { watchdogMs: 60_000 });
    await expect(runner.call({ ...req, budgetMs: 20 })).rejects.toThrow(SandboxTimeout);
  });

  it('an abort ends the call at once with a SandboxError and stops the work inside the JVM', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = never;
    const runner = createJvmRunner(jvm);
    const controller = new AbortController();
    const pending = runner.call({ ...req, signal: controller.signal });
    await new Promise((r) => setTimeout(r, 5));
    controller.abort();
    await expect(pending).rejects.toThrow(/aborted/);
    expect(jvm.calls[0]?.signal?.aborted).toBe(true);
    await expect(runner.call({ ...req, signal: controller.signal })).rejects.toThrow(SandboxError); // already aborted: nothing is sent
    expect(jvm.calls).toHaveLength(1);
  });

  it('an error from the JVM becomes a SandboxError that keeps the message', async () => {
    const jvm = createFakeJvm('running');
    jvm.onCall = () => {
      throw new Error('source has no method getFilters');
    };
    await expect(createJvmRunner(jvm).call({ ...req, method: 'getFilters' })).rejects.toThrow(/source has no method getFilters/);
    await expect(createJvmRunner(jvm).call({ ...req, method: 'getFilters' })).rejects.toBeInstanceOf(SandboxError);
  });

  it('a budget above 120 s is cut to 120 s, and the callId travels to the JVM', async () => {
    const jvm = createFakeJvm('running');
    await createJvmRunner(jvm).call({ ...req, budgetMs: 10_000_000, callId: 'c1' });
    expect(jvm.calls[0]).toMatchObject({ budgetMs: 120_000, callId: 'c1' });
  });

  it('dispose fails later calls', async () => {
    const jvm = createFakeJvm('running');
    const runner = createJvmRunner(jvm);
    runner.dispose();
    await expect(runner.call(req)).rejects.toThrow(SandboxError);
  });
});
