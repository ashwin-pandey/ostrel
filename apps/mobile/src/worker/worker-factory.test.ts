import { describe, expect, it } from 'vitest';
import { createRunner, type WorkerLike } from '@ostrel/source-runtime';
import { createWorkerFactory, type WebWorkerLike } from './worker-factory';

/** A Web Worker double: records posts, lets a test emit `message` and `error` events, and notes termination. */
class FakeWebWorker implements WebWorkerLike {
  posted: unknown[] = [];
  terminated = false;
  private listeners: Record<string, Array<(e: never) => void>> = {};
  postMessage(m: unknown) {
    if (this.terminated) throw new Error('posted to a terminated worker');
    this.posted.push(m);
  }
  addEventListener(type: 'message' | 'error' | 'messageerror', cb: (e: never) => void) {
    (this.listeners[type] ??= []).push(cb);
  }
  terminate() {
    this.terminated = true;
  }
  emit(type: string, e: unknown) {
    for (const cb of this.listeners[type] ?? []) cb(e as never);
  }
}

function setup() {
  const made: FakeWebWorker[] = [];
  const factory = createWorkerFactory(() => {
    const w = new FakeWebWorker();
    made.push(w);
    return w;
  });
  return { factory, made };
}

describe('createWorkerFactory', () => {
  it('returns a WorkerLike whose postMessage reaches the worker and whose terminate stops it', () => {
    const { factory, made } = setup();
    const w: WorkerLike = factory();
    w.postMessage({ t: 'run' });
    expect(made[0]!.posted).toEqual([{ t: 'run' }]);
    w.terminate();
    expect(made[0]!.terminated).toBe(true);
  });

  it('delivers the data of a message event to onMessage listeners', () => {
    const { factory, made } = setup();
    const w = factory();
    const got: unknown[] = [];
    w.onMessage((m) => got.push(m));
    made[0]!.emit('message', { data: { t: 'done' } });
    expect(got).toEqual([{ t: 'done' }]);
  });

  it('turns an error event into an Error for onError listeners', () => {
    const { factory, made } = setup();
    const w = factory();
    const errors: Error[] = [];
    w.onError((e) => errors.push(e));
    made[0]!.emit('error', { message: 'wasm load failed' });
    expect(errors[0]).toBeInstanceOf(Error);
    expect(errors[0]!.message).toContain('wasm load failed');
  });

  it('reports a messageerror (a message that could not be cloned) as an error too', () => {
    const { factory, made } = setup();
    const w = factory();
    const errors: Error[] = [];
    w.onError((e) => errors.push(e));
    made[0]!.emit('messageerror', {});
    expect(errors).toHaveLength(1);
  });

  it('gives every call its own fresh worker', () => {
    const { factory, made } = setup();
    factory();
    factory();
    expect(made).toHaveLength(2);
  });

  it('does nothing when terminate is called twice', () => {
    const { factory, made } = setup();
    const w = factory();
    w.terminate();
    expect(() => w.terminate()).not.toThrow();
    expect(made[0]!.terminated).toBe(true);
  });
});

describe('the factory with the runner', () => {
  it('a worker error rejects the pending call with a fatal sandbox error and the next call spawns a fresh worker', async () => {
    const { factory, made } = setup();
    const runner = createRunner(factory, { watchdogMs: 5_000, maxWorkers: 2 });
    const call = () => runner.call({ code: 'export default {}', sourceKey: 'k', method: 'getPopular', args: [], host: {}, budgetMs: 1_000 } as never);
    const first = call();
    await Promise.resolve();
    made[0]!.emit('error', { message: 'boom' });
    await expect(first).rejects.toThrow();
    expect(made[0]!.terminated).toBe(true);
    void call().catch(() => undefined);
    await Promise.resolve();
    expect(made.length).toBeGreaterThanOrEqual(2);
  });

  it('two overlapping calls use two workers', async () => {
    const { factory, made } = setup();
    const runner = createRunner(factory, { watchdogMs: 5_000, maxWorkers: 2 });
    const req = { code: 'export default {}', sourceKey: 'k', method: 'getPopular', args: [], host: {}, budgetMs: 1_000 } as never;
    void runner.call(req).catch(() => undefined);
    void runner.call(req).catch(() => undefined);
    await Promise.resolve();
    await Promise.resolve();
    expect(made).toHaveLength(2);
    runner.dispose?.();
  });
});
