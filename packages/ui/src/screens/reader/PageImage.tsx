import type { ImageRequest } from '@ostrel/core';
import { Loader } from '../../brand/Loader';
import { useOnline, useRetryOnReconnect } from '../../lib/connectivity';
import { usePageImage } from './use-page-image';

/** One page: a spinner while it loads, the image when ready, and a Retry button when it failed. */
export function PageImage({ req, label, onRatio }: { req: ImageRequest; label: string; onRatio?: (ratio: number) => void }) {
  const image = usePageImage(req);
  const online = useOnline();
  useRetryOnReconnect(image.retry, image.state === 'error');
  if (image.state === 'error')
    return (
      <div className="reader__fail">
        <p>{online ? '' : "You're offline. "}{label} could not be loaded.</p>
        <button type="button" className="btn btn--sm" onClick={(e) => {
            e.stopPropagation();
            image.retry();
          }}>
          Retry
        </button>
      </div>
    );
  if (!image.url) return <Loader />;
  return (
    <img
      className="reader__img"
      src={image.url}
      alt={label}
      draggable={false}
      onLoad={(e) => {
        const { naturalWidth, naturalHeight } = e.currentTarget;
        if (onRatio && naturalWidth > 0 && naturalHeight > 0) onRatio(naturalHeight / naturalWidth);
      }}
    />
  );
}
