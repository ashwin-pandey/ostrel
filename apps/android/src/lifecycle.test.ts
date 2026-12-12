import { describe, expect, it, vi } from 'vitest';
import { SandboxError, type CallRequest, type Runner } from '@ostrel/source-runtime';
import { createResilientRunner } from './lifecycle';

function fakeRunner(behaviour: 'ok' | 'dead' | 'hang') {
  const calls: CallRequest[] = [];
  let disposed = false;
  const r: Runner = {
    call: (req) => {
      calls.push(req);
      if (behaviour === 'hang') return new Promise(() => undefined);
      if (behaviour === 'dead') return Promise.reject(new SandboxError('worker gone', { fatal: true }));
      return Promise.resolve('result');
    },
    dispose: () => {
      disposed = true;
    },
  };
  return { r, calls, isDisposed: () => disposed };
}

describe('createResilientRunner', () => {
  it('forwards calls to the current runner', async () => {
    const a = fakeRunner('ok');
    const rr = createResilientRunner(() => a.r);
    await expect(rr.call({ code: 'c', method: 'm', args: [], host: {} })).resolves.toBe('result');
    expect(a.calls).toHaveLength(1);
  });

  it('onResume respawns a runner that does not answer the ping', async () => {
    const made = [fakeRunner('hang'), fakeRunner('ok')];
    let i = 0;
    const rr = createResilientRunner(() => made[i++]!.r, { pingTimeoutMs: 20 });
    await rr.resume();
    expect(made[0]!.isDisposed()).toBe(true);
    await expect(rr.call({ code: 'c', method: 'm', args: [], host: {} })).resolves.toBe('result');
    expect(made[1]!.calls.some((c) => c.method !== 'ping')).toBe(true);
  });

  it('onResume respawns a runner whose ping fails fatally', async () => {
    const made = [fakeRunner('dead'), fakeRunner('ok')];
    let i = 0;
    const rr = createResilientRunner(() => made[i++]!.r, { pingTimeoutMs: 200 });
    await rr.resume();
    expect(i).toBe(2);
    expect(made[0]!.isDisposed()).toBe(true);
  });

  it('onResume keeps a healthy runner', async () => {
    const a = fakeRunner('ok');
    let made = 0;
    const rr = createResilientRunner(() => {
      made++;
      return a.r;
    });
    await rr.resume();
    expect(made).toBe(1);
    expect(a.isDisposed()).toBe(false);
  });

  it('treats a non-fatal failure of the ping as alive (the engine answered)', async () => {
    const r: Runner = { call: () => Promise.reject(new SandboxError('no such method')), dispose: () => undefined };
    let made = 0;
    const rr = createResilientRunner(() => {
      made++;
      return r;
    });
    await rr.resume();
    expect(made).toBe(1);
  });
});

import { createForegroundRefresh } from './lifecycle';

describe('createForegroundRefresh', () => {
  const setup = () => {
    const order: string[] = [];
    let t = 0;
    let releaseUpdates: () => void = () => undefined;
    const updatesRun = vi.fn(() => {
      order.push('updates');
      return new Promise<void>((r) => (releaseUpdates = r));
    });
    const checkUpdates = vi.fn(async () => void order.push('check'));
    const f = createForegroundRefresh({ updatesRun, checkUpdates, now: () => t });
    return { f, order, updatesRun, checkUpdates, advance: (ms: number) => (t += ms), release: () => releaseUpdates() };
  };

  it('runs updates then checkUpdates, and returns before either finishes', async () => {
    const s = setup();
    const started = s.f.onForeground();
    expect(started).toBeUndefined(); // fire and forget: nothing to await
    expect(s.order).toEqual(['updates']);
    s.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(s.order).toEqual(['updates', 'check']);
  });

  it('a second foreground return within a minute does not run the pair again, a later one does', async () => {
    const s = setup();
    s.f.onForeground();
    s.release();
    await Promise.resolve();
    s.advance(30_000);
    s.f.onForeground();
    expect(s.updatesRun).toHaveBeenCalledTimes(1);
    s.advance(31_000);
    s.f.onForeground();
    expect(s.updatesRun).toHaveBeenCalledTimes(2);
  });

  it('a failing updates run does not stop the source check and never throws', async () => {
    const order: string[] = [];
    const f = createForegroundRefresh({
      updatesRun: async () => {
        throw new Error('offline');
      },
      checkUpdates: async () => void order.push('check'),
      now: () => 0,
    });
    expect(() => f.onForeground()).not.toThrow();
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['check']);
  });
});
