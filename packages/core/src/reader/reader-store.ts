import type { Page, ReadingMode } from '@ostrel/shared';

export type { ReadingMode };

export type ReaderState = {
  chapterId: number;
  pages: Page[];
  index: number;
  mode: ReadingMode;
  controlsVisible: boolean;
  /** Page indices kept decoded in memory, ascending. */
  decodedIndices: number[];
};

export type ReaderStoreDeps = {
  pages: Page[];
  chapterId: number;
  startIndex: number;
  mode: ReadingMode;
  /** How many page images may be decoded at once. Default 5. */
  windowSize?: number;
};

export type ReaderStore = {
  getState(): ReaderState;
  goto(i: number): void;
  next(): 'moved' | 'chapter-end';
  prev(): 'moved' | 'chapter-start';
  toggleControls(): void;
  setMode(m: ReadingMode): void;
  /** Webtoon scrolling reports the page at the top of the screen. Never toggles the controls. */
  onScrollIndex(i: number): void;
  subscribe(fn: (s: ReaderState) => void): () => void;
};

const DEFAULT_WINDOW = 5;

function clamp(i: number, length: number): number {
  if (length === 0 || !Number.isFinite(i)) return 0;
  return Math.min(Math.max(Math.trunc(i), 0), length - 1);
}

/** `size` indices centered on `index`, cut at both ends (it shrinks there rather than shifting). */
function windowAround(index: number, length: number, size: number): number[] {
  if (length === 0) return [];
  const before = Math.floor((size - 1) / 2);
  const after = size - 1 - before;
  const from = Math.max(0, index - before);
  const to = Math.min(length - 1, index + after);
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}

/** A plain closure store: no DOM, no timers. Reader UIs render from `getState()` and call the actions. */
export function createReaderStore(deps: ReaderStoreDeps): ReaderStore {
  const length = deps.pages.length;
  const size = Math.max(1, Math.trunc(deps.windowSize ?? DEFAULT_WINDOW));
  const listeners = new Set<(s: ReaderState) => void>();

  const build = (index: number, mode: ReadingMode, controlsVisible: boolean): ReaderState => ({
    chapterId: deps.chapterId,
    pages: deps.pages,
    index,
    mode,
    controlsVisible,
    decodedIndices: windowAround(index, length, size),
  });

  let state = build(clamp(deps.startIndex, length), deps.mode, false);

  const commit = (next: ReaderState): void => {
    state = next;
    for (const fn of [...listeners]) fn(state);
  };

  const moveTo = (i: number): void => {
    const index = clamp(i, length);
    if (index === state.index) return;
    commit(build(index, state.mode, state.controlsVisible));
  };

  return {
    getState: () => state,
    goto: moveTo,
    next() {
      if (state.index >= length - 1) return 'chapter-end';
      moveTo(state.index + 1);
      return 'moved';
    },
    prev() {
      if (state.index <= 0) return 'chapter-start';
      moveTo(state.index - 1);
      return 'moved';
    },
    toggleControls() {
      commit(build(state.index, state.mode, !state.controlsVisible));
    },
    setMode(m) {
      if (m === state.mode) return;
      commit(build(state.index, m, state.controlsVisible));
    },
    onScrollIndex: moveTo,
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export type TapZone = 'left' | 'center' | 'right';

/**
 * What a tap does under the "edges" preset: the centre toggles the controls, the side zones turn the page. Right to
 * left paging swaps the sides; vertical and webtoon read top to bottom and keep left as previous.
 */
export function tapAction(mode: ReadingMode, zone: TapZone, preset: 'edges'): 'next' | 'prev' | 'toggle' {
  if (preset !== 'edges' || zone === 'center') return 'toggle'; // 'edges' is the only preset so far
  const leftIsPrev = mode !== 'paged-rtl';
  if (zone === 'left') return leftIsPrev ? 'prev' : 'next';
  return leftIsPrev ? 'next' : 'prev';
}
