import { detectCrop, NO_CROP, type Insets } from './crop';

/** The longest side of the copy that is scanned: enough to find a margin, small enough to be instant. */
const SCAN_SIDE = 128;

/**
 * Looks at a loaded page image through a small canvas copy and returns its blank margins. Anything that goes wrong (no
 * canvas, an image the canvas may not read) means "do not crop": the page is shown as it is.
 */
export function analyseImage(img: HTMLImageElement, sides: 'all' | 'horizontal'): Insets {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!(w > 0 && h > 0)) return NO_CROP;
  try {
    const scale = Math.min(1, SCAN_SIDE / Math.max(w, h));
    const cw = Math.max(3, Math.round(w * scale));
    const ch = Math.max(3, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return NO_CROP;
    ctx.drawImage(img, 0, 0, cw, ch);
    return detectCrop(ctx.getImageData(0, 0, cw, ch).data, cw, ch, { sides });
  } catch {
    return NO_CROP;
  }
}
