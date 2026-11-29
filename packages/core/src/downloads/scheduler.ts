export const SCHEDULER_LIMITS = { maxRunning: 2, perSourceGapMs: 1000 } as const;

export type QueuedRow = { id: number; chapterId: number; sourceId: number; priority: number; queuedAt: number };
export type SchedulerInput = {
  queued: readonly QueuedRow[];
  running: readonly { chapterId: number; sourceId: number }[];
  /** When each source last finished (or failed) a chapter, in ms. */
  lastFinishBySource: ReadonlyMap<number, number>;
  now: number;
};
export type SchedulerDecision = { start: QueuedRow | null; waitMs: number | null };

/**
 * Pure scheduling rules over a snapshot: highest priority, then oldest queued time, then lowest id; at most
 * `maxRunning` at once; one chapter per source at a time; at least `perSourceGapMs` after a source last finished.
 * `waitMs` is the shortest wait until a chapter held back only by the gap could start (null when nothing waits).
 */
export function pickNext(input: SchedulerInput, limits: { maxRunning: number; perSourceGapMs: number } = SCHEDULER_LIMITS): SchedulerDecision {
  if (input.running.length >= limits.maxRunning) return { start: null, waitMs: null };
  const busy = new Set(input.running.map((r) => r.sourceId));
  const ordered = [...input.queued].sort((a, b) => b.priority - a.priority || a.queuedAt - b.queuedAt || a.id - b.id);
  let waitMs: number | null = null;
  for (const row of ordered) {
    if (busy.has(row.sourceId)) continue;
    const last = input.lastFinishBySource.get(row.sourceId);
    const wait = last === undefined ? 0 : last + limits.perSourceGapMs - input.now;
    if (wait <= 0) return { start: row, waitMs: null };
    waitMs = waitMs === null ? wait : Math.min(waitMs, wait);
  }
  return { start: null, waitMs };
}
