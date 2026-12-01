import { useQuery } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useRetryOnReconnect } from '../lib/connectivity';
import { usePlatform } from '../platform/Platform';
import { languageTag } from '../lib/format';
import { useCore } from '../shell/CoreProvider';

export type CoverItem = {
  id: number;
  sourceId: number;
  title: string;
  coverUrl?: string | null;
  unread?: number;
  downloaded?: boolean;
  lang?: string;
  inLibrary?: boolean;
};

/**
 * The poster tile of a series (the picture, or the generated letter while it loads and whenever it cannot be shown: no cover,
 * offline, a failed image). Images come from the image service as app files, never as base64. `className` adds the size
 * (`cv--sm`, `cv--lg`) or other classes, `children` are badges drawn over the poster, and `decorative` hides a tile that sits
 * next to the title (screen readers read the title, not the letter).
 */
export function CoverTile({ id, sourceId, title, coverUrl, className = '', decorative = false, children }: { id: number; sourceId: number; title: string; coverUrl?: string | null; className?: string; decorative?: boolean; children?: ReactNode }) {
  const core = useCore();
  const platform = usePlatform();
  // An image that would not draw is remembered for that image only: new data (a refetch, another address) is tried again.
  const [brokenKey, setBrokenKey] = useState<string | null>(null);
  const url = coverUrl ?? null;
  const image = useQuery({
    queryKey: ['cover', sourceId, url],
    queryFn: ({ signal }) => core.images.load({ sourceId, url: url as string }, signal),
    enabled: url !== null,
    staleTime: Infinity,
    // A cover that failed is tried again when the window comes back, without making loaded covers refetch.
    refetchOnWindowFocus: (query) => query.state.status === 'error',
  });
  const imageKey = `${url ?? ''}:${image.dataUpdatedAt}`;
  const broken = brokenKey === imageKey;
  useRetryOnReconnect(() => void image.refetch(), url !== null && (image.isError || broken));
  const src = image.data && !broken ? platform.fileUrl(image.data.path) : null;
  return (
    <div className={`cv cv--c${id % 6}${className ? ` ${className}` : ''}`} {...(decorative ? { 'aria-hidden': true } : {})}>
      {src ? <img src={src} alt="" loading="lazy" onError={() => setBrokenKey(imageKey)} /> : <span className="cv__letter">{(title.trim()[0] ?? '?').toUpperCase()}</span>}
      {children}
    </div>
  );
}

/** A series cover in a grid: the poster with its badges and the title under it. */
export function Cover({ item, dimInLibrary = false }: { item: CoverItem; dimInLibrary?: boolean }) {
  const dim = dimInLibrary && item.inLibrary === true;
  return (
    <div className="cover">
      <CoverTile id={item.id} sourceId={item.sourceId} title={item.title} coverUrl={item.coverUrl ?? null} className={dim ? 'cv--dim' : ''}>
        {item.unread ? <em className="ub">{item.unread}</em> : null}
        {item.downloaded ? (
          <em className="dlb" aria-label="Downloaded">
            <Check size={12} strokeWidth={2.5} aria-hidden="true" />
          </em>
        ) : null}
        {item.lang ? <em className="lng">{languageTag(item.lang)}</em> : null}
        {dim ? <em className="inlib">In library</em> : null}
      </CoverTile>
      <div className="cover__title">{item.title}</div>
    </div>
  );
}
