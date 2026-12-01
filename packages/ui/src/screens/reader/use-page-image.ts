import { useEffect, useRef, useState } from 'react';
import type { ImageRequest } from '@ostrel/core';
import { usePlatform } from '../../platform/Platform';
import type { PageRef } from '../../offline/types';
import { useCore } from '../../shell/CoreProvider';

/** The image service's request for a remote page; keeps the image address and headers when the page has them. */
export function toImageRequest(ref: Extract<PageRef, { kind: 'remote' }>): ImageRequest {
  // The shared PageRef has no image address field (yet); a Core that adds one is passed through.
  const extra = (ref as { imageUrl?: unknown }).imageUrl;
  const imageUrl = typeof extra === 'string' ? extra : undefined;
  return { sourceId: ref.sourceId, url: ref.url, ...(imageUrl ? { imageUrl } : {}), ...(ref.headers ? { headers: ref.headers } : {}) };
}

export type PageImageState = { url: string | null; state: 'loading' | 'ready' | 'error'; retry: () => void };

/**
 * Shows one page. A downloaded page (`kind: 'local'`) is a file already: its URL is made straight from the path and the
 * image service is never called. A remote page is loaded through the image service and its cached file shown. The URL
 * is handed back to the platform when the page unmounts or the page changes, so nothing piles up while reading.
 */
export function usePageImage(ref: PageRef | null): PageImageState {
  const core = useCore();
  const platform = usePlatform();
  const [result, setResult] = useState<{ url: string | null; state: 'loading' | 'ready' | 'error' }>({ url: null, state: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const latest = useRef(ref);
  latest.current = ref;
  const key = !ref ? null : ref.kind === 'local' ? `local\n${ref.path}` : `${ref.sourceId}\n${ref.url}\n${toImageRequest(ref).imageUrl ?? ''}`;

  useEffect(() => {
    const request = latest.current;
    if (!request) {
      setResult({ url: null, state: 'loading' });
      return;
    }
    const abort = new AbortController();
    let shown: string | null = null;
    if (request.kind === 'local') {
      shown = platform.fileUrl(request.path);
      setResult({ url: shown, state: 'ready' });
      return () => {
        if (shown) platform.releaseFileUrl(shown);
      };
    }
    setResult({ url: null, state: 'loading' });
    // A retry (the person pressed Retry, or the connection came back) must not rejoin a fetch that is already stuck.
    core.images.load({ ...toImageRequest(request), ...(attempt > 0 ? { fresh: true } : {}) }, abort.signal).then(
      (loaded) => {
        if (abort.signal.aborted) return;
        shown = platform.fileUrl(loaded.path);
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
