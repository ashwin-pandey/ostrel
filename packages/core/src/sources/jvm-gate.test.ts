import { describe, expect, it } from 'vitest';
import { createJvmCallGate } from './jvm-gate';

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Starts an acquire and reports whether it has been granted yet. */
function want(gate: ReturnType<typeof createJvmCallGate>, kind: 'source' | 'image', sourceId = 1, signal?: AbortSignal) {
  const r: { granted: boolean; release?: () => void; error?: unknown } = { granted: false };
  const p = gate.acquire(kind, { key: sourceId, ...(signal ? { signal } : {}) }).then(
    (release) => {
      r.granted = true;
      r.release = release;
    },
    (e: unknown) => {
      r.error = e;
    },
  );
  return Object.assign(r, { settled: p });
}

describe('JVM call gate (ITT-98 L21)', () => {
  it('at most 3 image calls run at once (capacity 4), the rest wait in order', async () => {
    const gate = createJvmCallGate({ capacity: 4 });
    const imgs = Array.from({ length: 6 }, () => want(gate, 'image'));
    await tick();
    expect(imgs.map((i) => i.granted)).toEqual([true, true, true, false, false, false]);
    imgs[0]?.release?.();
    await tick();
    expect(imgs.map((i) => i.granted)).toEqual([true, true, true, true, false, false]);
  });

  it('a source call always has room: three images leave one place, and a second source call waits for any release', async () => {
    const gate = createJvmCallGate({ capacity: 4 });
    const imgs = Array.from({ length: 5 }, () => want(gate, 'image'));
    const s1 = want(gate, 'source');
    const s2 = want(gate, 'source');
    await tick();
    expect(s1.granted).toBe(true);
    expect(s2.granted).toBe(false);
    imgs[0]?.release?.();
    await tick();
    expect(s2.granted).toBe(true); // a source call goes before the images that wait
    expect(imgs.slice(3).some((i) => i.granted)).toBe(false);
  });

  it('when a place frees, waiting source calls go before waiting images', async () => {
    const gate = createJvmCallGate({ capacity: 2 }); // one image at a time, one place for sources
    const i1 = want(gate, 'image');
    const i2 = want(gate, 'image');
    const s1 = want(gate, 'source');
    const s2 = want(gate, 'source');
    await tick();
    expect([i1.granted, i2.granted, s1.granted, s2.granted]).toEqual([true, false, true, false]);
    s1.release?.();
    await tick();
    expect([i2.granted, s2.granted]).toEqual([false, true]);
  });

  it('an aborted waiter leaves the queue and rejects with an AbortError; a granted slot is not taken for it', async () => {
    const gate = createJvmCallGate({ capacity: 2 });
    const first = want(gate, 'image');
    const c = new AbortController();
    const waiting = want(gate, 'image', 1, c.signal);
    const behind = want(gate, 'image');
    await tick();
    c.abort();
    await waiting.settled;
    expect((waiting.error as Error).name).toBe('AbortError');
    first.release?.();
    await tick();
    expect(behind.granted).toBe(true);
    expect(waiting.granted).toBe(false);
    const aborted = new AbortController();
    aborted.abort();
    await expect(gate.acquire('image', { signal: aborted.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('the image queue is bounded: beyond 100 the oldest are dropped, the newest stay', async () => {
    const gate = createJvmCallGate({ capacity: 4 });
    const all = Array.from({ length: 3 + 130 }, () => want(gate, 'image'));
    await tick();
    const waiting = all.slice(3);
    const dropped = waiting.filter((w) => w.error !== undefined);
    expect(dropped).toHaveLength(30);
    expect((dropped[0]?.error as Error).name).toBe('AbortError');
    expect(waiting.slice(0, 30).every((w) => w.error !== undefined)).toBe(true); // the oldest
    expect(waiting.slice(30).every((w) => w.error === undefined && !w.granted)).toBe(true);
    expect(gate.stats().waitingImages).toBe(100);
  });

  it('waiting images are served fairly between sources', async () => {
    const gate = createJvmCallGate({ capacity: 2 }); // one image at a time
    const grants: string[] = [];
    const holder = want(gate, 'image', 1);
    await tick();
    const queue = (name: string, sourceId: number) =>
      gate.acquire('image', { key: sourceId }).then((release) => {
        grants.push(name);
        release(); // the next waiter is served at once
      });
    const all = [queue('A1', 1), queue('A2', 1), queue('A3', 1), queue('A4', 1), queue('B1', 2), queue('B2', 2)];
    holder.release?.();
    await Promise.all(all);
    expect(grants).toHaveLength(6);
    // one source's backlog does not keep the other waiting: B is served within the first three grants
    expect(grants.slice(0, 3)).toContain('B1');
    // and within each source the order is kept
    expect(grants.filter((g) => g.startsWith('A'))).toEqual(['A1', 'A2', 'A3', 'A4']);
    expect(grants.filter((g) => g.startsWith('B'))).toEqual(['B1', 'B2']);
  });

  it('the limits follow a changed capacity', async () => {
    const gate = createJvmCallGate({ capacity: 4 });
    gate.setCapacity(2);
    const imgs = Array.from({ length: 3 }, () => want(gate, 'image'));
    await tick();
    expect(imgs.map((i) => i.granted)).toEqual([true, false, false]); // capacity 2 leaves one image at a time
    gate.setCapacity(8);
    imgs[0]?.release?.();
    await tick();
    expect(imgs.filter((i) => i.granted).length).toBeGreaterThanOrEqual(2);
  });

  it('release is safe to call twice', async () => {
    const gate = createJvmCallGate({ capacity: 4 });
    const a = want(gate, 'source');
    await tick();
    a.release?.();
    a.release?.();
    expect(gate.stats().running).toBe(0);
  });
});
