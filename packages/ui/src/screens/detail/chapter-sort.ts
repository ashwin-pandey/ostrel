import { useState } from 'react';
import type { Chapter } from '@ostrel/core';

export type ChapterSort = 'source' | 'number-desc' | 'number-asc' | 'date-desc' | 'date-asc';

/** What the source returned: position 0 is the newest chapter. */
export const DEFAULT_SORT: ChapterSort = 'source';

const ALL: ChapterSort[] = ['source', 'number-desc', 'number-asc', 'date-desc', 'date-asc'];

export const SORT_LABEL: Record<ChapterSort, string> = {
  source: 'Newest first (as the source lists them)',
  'number-desc': 'Chapter number, high to low',
  'number-asc': 'Chapter number, low to high',
  'date-desc': 'Upload date, newest first',
  'date-asc': 'Upload date, oldest first',
};

/** Date sorting is offered only when the source gave at least one upload date. */
export function availableSorts(chapters: Pick<Chapter, 'uploadedAt'>[]): ChapterSort[] {
  const dated = chapters.some((c) => c.uploadedAt !== null);
  return dated ? ALL : ALL.filter((s) => !s.startsWith('date'));
}

/**
 * A new, sorted list. Chapters with no number (or no date) go last in either direction, and chapters that compare
 * equal keep the source order, so the result is stable and nothing is lost or invented.
 */
export function sortChapters<T extends Pick<Chapter, 'position' | 'number' | 'uploadedAt'>>(chapters: T[], sort: ChapterSort): T[] {
  const bySource = (a: T, b: T) => a.position - b.position;
  const keyed = (key: (c: T) => number | null, dir: 1 | -1) => (a: T, b: T) => {
    const x = key(a);
    const y = key(b);
    if (x === null && y === null) return bySource(a, b);
    if (x === null) return 1;
    if (y === null) return -1;
    return x === y ? bySource(a, b) : (x - y) * dir;
  };
  const compare =
    sort === 'number-asc' ? keyed((c) => c.number, 1)
    : sort === 'number-desc' ? keyed((c) => c.number, -1)
    : sort === 'date-asc' ? keyed((c) => c.uploadedAt, 1)
    : sort === 'date-desc' ? keyed((c) => c.uploadedAt, -1)
    : bySource;
  return [...chapters].sort(compare);
}

const storageKey = (mangaId: number) => `ostrel:chapter-sort:${mangaId}`;

function read(mangaId: number): ChapterSort {
  try {
    const v = localStorage.getItem(storageKey(mangaId));
    return ALL.includes(v as ChapterSort) ? (v as ChapterSort) : DEFAULT_SORT;
  } catch {
    return DEFAULT_SORT;
  }
}

/**
 * The chosen sort of one series. It is remembered on this device (a per-viewer convenience, so a refused or cleared
 * storage only loses the choice) and never changes what core stores.
 */
export function useChapterSort(mangaId: number): [ChapterSort, (sort: ChapterSort) => void] {
  const [state, setState] = useState<{ id: number; sort: ChapterSort }>(() => ({ id: mangaId, sort: read(mangaId) }));
  const sort = state.id === mangaId ? state.sort : read(mangaId);
  const set = (next: ChapterSort) => {
    setState({ id: mangaId, sort: next });
    try {
      localStorage.setItem(storageKey(mangaId), next);
    } catch {
      /* the choice then lasts until the screen closes */
    }
  };
  return [sort, set];
}
