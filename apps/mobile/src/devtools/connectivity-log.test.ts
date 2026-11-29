import { describe, expect, it } from 'vitest';
import { startConnectivityLog } from './connectivity-log';

function fakeTarget() {
  const fns = new Map<string, Set<() => void>>();
  return {
    addEventListener: (t: string, f: () => void) => void (fns.get(t) ?? fns.set(t, new Set()).get(t)!).add(f),
    removeEventListener: (t: string, f: () => void) => void fns.get(t)?.delete(f),
    fire: (t: string) => fns.get(t)?.forEach((f) => f()),
    count: () => [...fns.values()].reduce((n, s) => n + s.size, 0),
  };
}

function setup(over: { write?: (t: string) => void | Promise<void>; max?: number } = {}) {
  const win = fakeTarget();
  const doc = Object.assign(fakeTarget(), { visibilityState: 'visible' });
  let t = Date.parse('2026-12-01T12:00:00Z');
  let onLine = true;
  const log = startConnectivityLog({ win, doc, onLine: () => onLine, now: () => t, ...over });
  return { win, doc, log, tick: (ms: number) => (t += ms), setOnLine: (v: boolean) => (onLine = v) };
}

describe('startConnectivityLog', () => {
  it('records the events that could explain a flap, with onLine, visibility and the gaps', () => {
    const s = setup();
    s.setOnLine(false);
    s.win.fire('offline');
    s.tick(250);
    s.setOnLine(true);
    s.win.fire('online');
    s.tick(100);
    s.doc.visibilityState = 'hidden';
    s.doc.fire('visibilitychange');
    const [a, b, c] = s.log.entries();
    expect(a).toMatchObject({ event: 'offline', sinceLastMs: null, sinceSameMs: null });
    expect(b).toMatchObject({ event: 'online', sinceLastMs: 250, onLine: true });
    expect(c).toMatchObject({ event: 'visibilitychange', visibility: 'hidden', sinceLastMs: 100 });
    expect(s.log.text().split('\n')).toHaveLength(4);
  });

  it('listens to online, offline, focus, blur, pageshow, pagehide and visibilitychange, and stop removes them all', () => {
    const s = setup();
    for (const e of ['online', 'offline', 'focus', 'blur', 'pageshow', 'pagehide']) s.win.fire(e);
    s.doc.fire('visibilitychange');
    expect(s.log.entries().map((e) => e.event)).toEqual(['online', 'offline', 'focus', 'blur', 'pageshow', 'pagehide', 'visibilitychange']);
    s.log.stop();
    expect(s.win.count() + s.doc.count()).toBe(0);
  });

  it('keeps only the newest entries', () => {
    const s = setup({ max: 3 });
    for (let i = 0; i < 5; i++) {
      s.win.fire(i % 2 ? 'online' : 'offline');
      s.tick(1);
    }
    expect(s.log.entries()).toHaveLength(3);
  });

  it('summary counts events and spots a burst of online/offline events', () => {
    const s = setup();
    for (let i = 0; i < 8; i++) {
      s.win.fire(i % 2 ? 'online' : 'offline');
      s.tick(500);
    }
    s.win.fire('focus');
    expect(s.log.summary()).toMatchObject({ counts: { online: 4, offline: 4, focus: 1 }, maxNetworkEventsIn10s: 8, flapping: true });
  });

  it('a few well spaced events are not a flap', () => {
    const s = setup();
    for (let i = 0; i < 4; i++) {
      s.win.fire(i % 2 ? 'online' : 'offline');
      s.tick(60_000);
    }
    expect(s.log.summary()).toMatchObject({ maxNetworkEventsIn10s: 1, flapping: false });
  });

  it('writes the log text after each event, in order, and a failing writer does not break it', async () => {
    const written: string[] = [];
    let calls = 0;
    const s = setup({
      write: async (text) => {
        if (++calls === 2) throw new Error('disk full');
        written.push(text);
      },
    });
    s.win.fire('offline');
    s.win.fire('online');
    s.win.fire('focus');
    await s.log.flush();
    expect(calls).toBe(3);
    expect(written).toHaveLength(2);
    expect(written[1]?.split('\n').filter(Boolean)).toHaveLength(3);
  });
});
