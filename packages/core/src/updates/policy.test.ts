import type { MangaStatus } from '@ostrel/shared';
import { describe, expect, it } from 'vitest';
import { shouldCheck, type CheckInput } from './policy';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-10T12:00:00Z');

const input = (over: Partial<CheckInput> = {}): CheckInput => ({
  status: 'ongoing' as MangaStatus,
  lastCheckedAt: NOW - 100 * DAY,
  lastNewChapterAt: NOW - 3 * DAY,
  sourceUsable: true,
  excludedCategory: false,
  skipCompleted: true,
  ...over,
});

const ago = (ms: number) => NOW - ms;

describe('shouldCheck', () => {
  it('a series that was never checked is always checked', () => {
    expect(shouldCheck(input({ lastCheckedAt: null, lastNewChapterAt: null, status: 'hiatus' }), NOW, 'open')).toEqual({ check: true, reason: 'never-checked' });
  });

  it('a series with a chapter 3 days ago is due after 6 h and not after 5 h', () => {
    expect(shouldCheck(input({ lastCheckedAt: ago(5 * HOUR) }), NOW, 'open').check).toBe(false);
    expect(shouldCheck(input({ lastCheckedAt: ago(5 * HOUR + 59 * 60_000) }), NOW, 'open').check).toBe(false);
    expect(shouldCheck(input({ lastCheckedAt: ago(6 * HOUR) }), NOW, 'open')).toEqual({ check: true, reason: 'due' });
  });

  it('a series with a chapter 60 days ago is due after 24 h, not before', () => {
    const base = { lastNewChapterAt: ago(60 * DAY) };
    expect(shouldCheck(input({ ...base, lastCheckedAt: ago(23 * HOUR) }), NOW, 'open').check).toBe(false);
    expect(shouldCheck(input({ ...base, lastCheckedAt: ago(24 * HOUR) }), NOW, 'open').check).toBe(true);
  });

  it('an old series is due after 72 h, and so is one that never had a new chapter', () => {
    for (const lastNewChapterAt of [ago(200 * DAY), null]) {
      expect(shouldCheck(input({ lastNewChapterAt, lastCheckedAt: ago(71 * HOUR) }), NOW, 'open').check).toBe(false);
      expect(shouldCheck(input({ lastNewChapterAt, lastCheckedAt: ago(72 * HOUR) }), NOW, 'open').check).toBe(true);
    }
  });

  it('the age bands switch at 14 and 90 days', () => {
    const due = (days: number, sinceCheckH: number) => shouldCheck(input({ lastNewChapterAt: ago(days * DAY), lastCheckedAt: ago(sinceCheckH * HOUR) }), NOW, 'open').check;
    expect(due(13.9, 6)).toBe(true); // under 14 days: 6 h
    expect(due(14, 6)).toBe(false); // 14 days: the 24 h band
    expect(due(14, 24)).toBe(true);
    expect(due(89.9, 24)).toBe(true); // under 90 days: 24 h
    expect(due(90, 24)).toBe(false); // 90 days: the 72 h band
    expect(due(90, 72)).toBe(true);
  });

  it('a hiatus series is due after 72 h even with a recent chapter', () => {
    expect(shouldCheck(input({ status: 'hiatus', lastCheckedAt: ago(71 * HOUR) }), NOW, 'open').check).toBe(false);
    expect(shouldCheck(input({ status: 'hiatus', lastCheckedAt: ago(72 * HOUR) }), NOW, 'open').check).toBe(true);
  });

  it('completed and cancelled are skipped when skipCompleted is on and checked when it is off', () => {
    for (const status of ['completed', 'cancelled'] as const) {
      expect(shouldCheck(input({ status }), NOW, 'open')).toEqual({ check: false, reason: 'completed' });
      expect(shouldCheck(input({ status, skipCompleted: false }), NOW, 'open').check).toBe(true);
    }
    // other statuses are not "completed"
    for (const status of ['unknown', 'ongoing', 'hiatus', 'licensed', 'publishingFinished'] as const) {
      expect(shouldCheck(input({ status }), NOW, 'open').reason).not.toBe('completed');
    }
  });

  it('an unusable source and an excluded category are never checked, whatever else is true', () => {
    expect(shouldCheck(input({ sourceUsable: false, lastCheckedAt: null }), NOW, 'manual')).toEqual({ check: false, reason: 'source-unusable' });
    expect(shouldCheck(input({ excludedCategory: true, lastCheckedAt: null }), NOW, 'manual')).toEqual({ check: false, reason: 'category-excluded' });
    expect(shouldCheck(input({ sourceUsable: false, excludedCategory: true }), NOW, 'open').check).toBe(false);
  });

  it('manual ignores the intervals but not an unusable source, an excluded category or a skipped completed series', () => {
    expect(shouldCheck(input({ lastCheckedAt: ago(HOUR) }), NOW, 'manual')).toEqual({ check: true, reason: 'manual' });
    expect(shouldCheck(input({ status: 'completed', lastCheckedAt: ago(HOUR) }), NOW, 'manual').check).toBe(false);
  });

  it('background follows the same intervals as open', () => {
    expect(shouldCheck(input({ lastCheckedAt: ago(HOUR) }), NOW, 'background').check).toBe(false);
    expect(shouldCheck(input({ lastCheckedAt: ago(7 * HOUR) }), NOW, 'background').check).toBe(true);
  });

  it('a lastCheckedAt in the future (clock moved back) counts as due', () => {
    expect(shouldCheck(input({ lastCheckedAt: NOW + 10 * DAY }), NOW, 'open').check).toBe(true);
  });

  it('a lastNewChapterAt in the future is treated as recent', () => {
    expect(shouldCheck(input({ lastNewChapterAt: NOW + 5 * DAY, lastCheckedAt: ago(6 * HOUR) }), NOW, 'open').check).toBe(true);
    expect(shouldCheck(input({ lastNewChapterAt: NOW + 5 * DAY, lastCheckedAt: ago(5 * HOUR) }), NOW, 'open').check).toBe(false);
  });
});
