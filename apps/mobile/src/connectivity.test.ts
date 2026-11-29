import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStableConnectivity, type RawConnectivity } from './connectivity';

/** A raw source the test drives by hand. */
function raw(initial = true) {
  let value = initial;
  const fns = new Set<(o: boolean) => void>();
  const source: RawConnectivity = {
    online: () => value,
    subscribe: (fn) => {
      fns.add(fn);
      return () => fns.delete(fn);
    },
  };
  return {
    source,
    fire: (o: boolean) => {
      value = o;
      [...fns].forEach((f) => f(o));
    },
    listeners: () => fns.size,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('createStableConnectivity', () => {
  it('starts from the raw state', () => {
    expect(createStableConnectivity(raw(true).source).online()).toBe(true);
    expect(createStableConnectivity(raw(false).source).online()).toBe(false);
  });

  it('repeated online events while already online report nothing (the retry loop)', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 1000 });
    const seen = vi.fn();
    c.subscribe(seen);
    for (let i = 0; i < 10; i++) r.fire(true);
    vi.advanceTimersByTime(5000);
    expect(seen).not.toHaveBeenCalled();
  });

  it('a change that holds is reported once, after the settle time', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 1000 });
    const seen = vi.fn();
    c.subscribe(seen);
    r.fire(false);
    expect(c.online()).toBe(true); // not settled yet
    vi.advanceTimersByTime(999);
    expect(seen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    expect(seen.mock.calls).toEqual([[false]]);
    expect(c.online()).toBe(false);
    r.fire(true);
    vi.advanceTimersByTime(1000);
    expect(seen.mock.calls).toEqual([[false], [true]]);
  });

  it('a flap that reverts inside the window is never reported', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 1000 });
    const seen = vi.fn();
    c.subscribe(seen);
    r.fire(false);
    vi.advanceTimersByTime(400);
    r.fire(true);
    vi.advanceTimersByTime(5000);
    expect(seen).not.toHaveBeenCalled();
    expect(c.online()).toBe(true);
  });

  it('a burst of alternating events yields at most one report, for the state it ends in', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 1000 });
    const seen = vi.fn();
    c.subscribe(seen);
    for (let i = 0; i < 21; i++) {
      r.fire(i % 2 === 0 ? false : true);
      vi.advanceTimersByTime(100);
    }
    // 21 events: the last one (i = 20) was offline
    vi.advanceTimersByTime(5000);
    expect(seen.mock.calls).toEqual([[false]]);
  });

  it('shares one raw subscription between listeners and drops it with the last one', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 10 });
    const a = vi.fn();
    const b = vi.fn();
    const offA = c.subscribe(a);
    const offB = c.subscribe(b);
    expect(r.listeners()).toBe(1);
    r.fire(false);
    vi.advanceTimersByTime(20);
    expect(a).toHaveBeenCalledWith(false);
    expect(b).toHaveBeenCalledWith(false);
    offA();
    expect(r.listeners()).toBe(1);
    offB();
    expect(r.listeners()).toBe(0);
  });

  it('a pending change is dropped when the last listener leaves', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 1000 });
    const seen = vi.fn();
    const off = c.subscribe(seen);
    r.fire(false);
    off();
    vi.advanceTimersByTime(5000);
    expect(seen).not.toHaveBeenCalled();
  });

  it('a listener that throws does not stop the others', () => {
    const r = raw(true);
    const c = createStableConnectivity(r.source, { settleMs: 10 });
    const good = vi.fn();
    c.subscribe(() => {
      throw new Error('boom');
    });
    c.subscribe(good);
    r.fire(false);
    expect(() => vi.advanceTimersByTime(20)).not.toThrow();
    expect(good).toHaveBeenCalledWith(false);
  });
});
