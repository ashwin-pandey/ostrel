import { useEffect, useRef, useState } from 'react';
import type { ImageRequest } from '@ostrel/core';
import { usePlatform } from '../../platform/Platform';
import { useCore } from '../../shell/CoreProvider';

export type PageImageState = { url: string | null; state: 'loading' | 'ready' | 'error'; retry: () => void };

/**
 * Loads one page through the image service and turns the cached file into a URL the page can show. The URL is
 * handed back to the platform when the page unmounts or the request changes, so nothing piles up while reading.
 */
export function usePageImage(req: ImageRequest | null): PageImageState {
  const core = useCore();
  const platform = usePlatform();
  const [result, setResult] = useState<{ url: string | null; state: 'loading' | 'ready' | 'error' }>({ url: null, state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(req);
  latest.current = req;
  const key = req ? `${req.sourceId}\n${req.url}\n${req.imageUrl ?? ''}` : null;

  useEffect(() => {
    const request = latest.current;
    if (!request) {
      setResult({ url: null, state: 'loading' });
      return;
    }
    const abort = new AbortController();
    let shown: string | null = null;
    setResult({ url: null, state: 'loading' });
    core.images.load(request, abort.signal).then(
      (image) => {
        if (abort.signal.aborted) return;
        shown = platform.fileUrl(image.path);
        setResult({ url: shown, state: 'ready' });
      },
      () => {
        if (!abort.signal.aborted) setResult({ url: null, state: 'error' });
      },
    );
    return () => {
      abort.abort();
      if (shown) platform.releaseFileUrl(shown);
    };
  }, [core, platform, key, attempt]);

  return { ...result, retry: () => setAttempt((n) => n + 1) };
}
