import { describe, expect, it } from 'vitest';
import { pickNext, SCHEDULER_LIMITS, type QueuedRow } from './scheduler';

const row = (chapterId: number, sourceId: number, priority = 0, queuedAt = chapterId, id = chapterId): QueuedRow => ({ chapterId, sourceId, priority, queuedAt, id });
const none = new Map<number, number>();

describe('pickNext (pure scheduling rules)', () => {
  it('has the documented limits: 2 running overall, 1 000 ms between chapters of one source', () => {
    expect(SCHEDULER_LIMITS).toEqual({ maxRunning: 2, perSourceGapMs: 1000 });
  });

  it('picks the highest priority first, then the oldest queued time, then the lowest id', () => {
    const queued = [row(1, 1, 0, 50), row(2, 2, 5, 90), row(3, 3, 0, 10), row(4, 4, 0, 10, 99)];
    expect(pickNext({ queued, running: [], lastFinishBySource: none, now: 1000 }).start?.chapterId).toBe(2);
    expect(pickNext({ queued: queued.filter((r) => r.chapterId !== 2), running: [], lastFinishBySource: none, now: 1000 }).start?.chapterId).toBe(3);
  });

  it('starts nothing when 2 chapters already run', () => {
    expect(pickNext({ queued: [row(3, 3)], running: [{ chapterId: 1, sourceId: 1 }, { chapterId: 2, sourceId: 2 }], lastFinishBySource: none, now: 0 })).toEqual({ start: null, waitMs: null });
  });

  it('skips a source that already has a running chapter and takes the next source instead', () => {
    const r = pickNext({ queued: [row(2, 1), row(3, 2)], running: [{ chapterId: 1, sourceId: 1 }], lastFinishBySource: none, now: 0 });
    expect(r.start?.chapterId).toBe(3);
  });

  it('waits when a source finished less than 1 000 ms ago and says for how long', () => {
    const last = new Map([[1, 10_000]]);
    expect(pickNext({ queued: [row(2, 1)], running: [], lastFinishBySource: last, now: 10_400 })).toEqual({ start: null, waitMs: 600 });
    expect(pickNext({ queued: [row(2, 1)], running: [], lastFinishBySource: last, now: 11_000 }).start?.chapterId).toBe(2);
  });

  it('a waiting source does not hold back another source, and waitMs is the shortest wait', () => {
    const last = new Map([[1, 10_000], [2, 10_300]]);
    expect(pickNext({ queued: [row(5, 1), row(6, 2)], running: [], lastFinishBySource: last, now: 10_500 })).toEqual({ start: null, waitMs: 500 });
    expect(pickNext({ queued: [row(5, 1), row(6, 2), row(7, 3)], running: [], lastFinishBySource: last, now: 10_500 }).start?.chapterId).toBe(7);
  });

  it('an empty queue starts nothing and needs no wake-up', () => {
    expect(pickNext({ queued: [], running: [], lastFinishBySource: none, now: 0 })).toEqual({ start: null, waitMs: null });
  });

  it('never mutates its input', () => {
    const queued = [row(2, 1, 0, 9), row(1, 1, 0, 1)];
    const copy = structuredClone(queued);
    pickNext({ queued, running: [], lastFinishBySource: none, now: 0 });
    expect(queued).toEqual(copy);
  });
});
