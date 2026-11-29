import type { MangaStatus } from '@ostrel/shared';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export type CheckInput = {
  status: MangaStatus;
  lastCheckedAt: number | null;
  lastNewChapterAt: number | null;
  sourceUsable: boolean;
  excludedCategory: boolean;
  skipCompleted: boolean;
};

export type CheckDecision = {
  check: boolean;
  reason: 'never-checked' | 'source-unusable' | 'category-excluded' | 'completed' | 'manual' | 'due' | 'not-due';
};

/**
 * How long to leave a series alone after checking it, by how lively it is: 6 h when its last new chapter is under
 * 14 days old, 24 h under 90 days, 72 h otherwise (including never) and always for a series on hiatus.
 */
export function intervalFor(status: MangaStatus, lastNewChapterAt: number | null, now: number): number {
  if (status === 'hiatus' || lastNewChapterAt === null) return 72 * HOUR;
  const age = now - lastNewChapterAt; // a time in the future gives a negative age: recent
  if (age < 14 * DAY) return 6 * HOUR;
  if (age < 90 * DAY) return 24 * HOUR;
  return 72 * HOUR;
}

/**
 * Whether a library update should look at this series now. Pure. An unusable source and an excluded category are never
 * checked; completed and cancelled series are skipped while `skipCompleted` is on; a series never checked is always
 * due; a manual update ignores the intervals and nothing else.
 */
export function shouldCheck(i: CheckInput, now: number, trigger: 'open' | 'manual' | 'background'): CheckDecision {
  if (!i.sourceUsable) return { check: false, reason: 'source-unusable' };
  if (i.excludedCategory) return { check: false, reason: 'category-excluded' };
  if (i.skipCompleted && (i.status === 'completed' || i.status === 'cancelled')) return { check: false, reason: 'completed' };
  if (i.lastCheckedAt === null) return { check: true, reason: 'never-checked' };
  if (trigger === 'manual') return { check: true, reason: 'manual' };
  const since = now - i.lastCheckedAt;
  if (since < 0) return { check: true, reason: 'due' }; // stored time in the future: the clock moved back
  return since >= intervalFor(i.status, i.lastNewChapterAt, now) ? { check: true, reason: 'due' } : { check: false, reason: 'not-due' };
}
