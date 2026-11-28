import { useEffect } from 'react';
import type { ReaderStore } from '@ostrel/core';
import { useCore } from '../../shell/CoreProvider';

const IDLE_MS = 1000;

/**
 * Saves the page one second after the last change, at once when the app goes to the background, and on close, so a
 * killed app loses at most the last second. A chapter that opens on its last page is saved straight away (that is
 * what marks a short chapter read). Reading time goes to the history when the reader is left or hidden.
 */
export function useReaderProgress(store: ReaderStore, chapterId: number, total: number): void {
  const core = useCore();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastSaved = store.getState().index >= total - 1 ? -1 : store.getState().index;
    let since = Date.now();

    const saveNow = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const index = store.getState().index;
      if (index === lastSaved) return;
      lastSaved = index;
      core.chapters.saveProgress(chapterId, index, total).catch(() => undefined);
    };
    const record = () => {
      const seconds = Math.max(0, Math.round((Date.now() - since) / 1000));
      since = Date.now();
      core.history.record(chapterId, seconds).catch(() => undefined);
    };
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') return;
      saveNow();
      record();
    };

    const unsubscribe = store.subscribe(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(saveNow, IDLE_MS);
    });
    document.addEventListener('visibilitychange', onVisibility);
    if (lastSaved === -1) saveNow();
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      saveNow();
      record();
    };
  }, [core, store, chapterId, total]);
}
