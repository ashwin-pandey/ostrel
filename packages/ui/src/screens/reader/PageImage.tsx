import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Loader } from '../../brand/Loader';
import { useOnline, useRetryOnReconnect } from '../../lib/connectivity';
import type { PageRef } from '../../offline/types';
import { analyseImage } from './crop-canvas';
import { isNoCrop, NO_CROP, type Insets } from './crop';
import { usePageImage } from './use-page-image';

/** `'all'` cuts blank margins on every side (paged); `'sides'` only left and right (webtoon keeps its slot heights). */
export type CropMode = false | 'all' | 'sides';

/**
 * One page: a spinner while it loads, the image when ready, and a Retry button when it failed. With `crop` the blank
 * margins are cut off (measured once per loaded image on a small copy); `onRatio` then reports the height-to-width
 * ratio of what is shown, so a webtoon slot is sized to the cropped page.
 */
export function PageImage({ req, label, onRatio, crop = false }: { req: PageRef; label: string; onRatio?: (ratio: number) => void; crop?: CropMode }) {
  const image = usePageImage(req);
  const online = useOnline();
  useRetryOnReconnect(image.retry, image.state === 'error');
  const imgRef = useRef<HTMLImageElement>(null);
  const [loaded, setLoaded] = useState<{ w: number; h: number } | null>(null);
  const [insets, setInsets] = useState<Insets>(NO_CROP);
  const report = useRef(onRatio);
  report.current = onRatio;

  // A different page (or a retry that produced a new address) starts again.
  useEffect(() => {
    setLoaded(null);
    setInsets(NO_CROP);
  }, [image.url]);

  // Measure when the image is there and cropping is on; forget the measurement when it is turned off.
  useEffect(() => {
    const img = imgRef.current;
    if (!loaded || !img) return;
    const next = crop ? analyseImage(img, crop === 'sides' ? 'horizontal' : 'all') : NO_CROP;
    setInsets(next);
    const wx = 1 - next.left - next.right;
    const wy = 1 - next.top - next.bottom;
    report.current?.((loaded.h * wy) / (loaded.w * wx));
  }, [loaded, crop]);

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
  if (!image.url) return <div className="reader__wait"><Loader /></div>;

  const cropped = crop && !isNoCrop(insets);
  const wx = 1 - insets.left - insets.right;
  const wy = 1 - insets.top - insets.bottom;
  const wrapperStyle = cropped && loaded ? ({ '--crop-ar': (loaded.w * wx) / (loaded.h * wy) } as CSSProperties) : undefined;
  const imgStyle: CSSProperties | undefined = cropped
    ? crop === 'sides'
      ? { width: `${100 / wx}%`, marginLeft: `${(-insets.left / wx) * 100}%` }
      : { width: `${100 / wx}%`, height: `${100 / wy}%`, left: `${(-insets.left / wx) * 100}%`, top: `${(-insets.top / wy) * 100}%` }
    : undefined;
  return (
    <div className={cropped ? `reader__crop reader__crop--${crop}` : 'reader__uncropped'} style={wrapperStyle} data-cropped={cropped ? 'true' : undefined}>
      <img
        ref={imgRef}
        className={cropped ? 'reader__img reader__img--cropped' : 'reader__img'}
        style={imgStyle}
        src={image.url}
        alt={label}
        draggable={false}
        onLoad={(e) => {
          const { naturalWidth, naturalHeight } = e.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) {
            setLoaded({ w: naturalWidth, h: naturalHeight });
            // The slot learns the real proportions now, not after a later effect; with cropping the measured ratio follows.
            if (!crop) report.current?.(naturalHeight / naturalWidth);
          }
        }}
      />
    </div>
  );
}
