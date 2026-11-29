/** How much to cut from each side of a page, as a fraction (0 to 1) of that dimension. */
export type Insets = { left: number; top: number; right: number; bottom: number };

export const NO_CROP: Insets = Object.freeze({ left: 0, top: 0, right: 0, bottom: 0 });

export type CropOptions = {
  /** How far a pixel's channel may differ from the background and still count as background (0 to 255, default 24). */
  tolerance?: number;
  /** The most that is ever cut from one side (default 0.15), so a mostly empty page cannot lose its content. */
  maxCrop?: number;
  /** 'horizontal' only cuts left and right (webtoon: slots keep their height). Default 'all'. */
  sides?: 'all' | 'horizontal';
};

type Rgb = [number, number, number];

/** The background colour: the colour three or four of the corners agree on, or null when no colour has that majority. */
function background(px: (x: number, y: number) => Rgb, w: number, h: number, tol: number): Rgb | null {
  const corners = [px(0, 0), px(w - 1, 0), px(0, h - 1), px(w - 1, h - 1)];
  const close = (a: Rgb, b: Rgb) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) <= tol;
  for (const c of corners) if (corners.filter((o) => close(c, o)).length >= 3) return c;
  return null;
}

/**
 * Finds the blank margins around a page from its pixels (RGBA, row by row; a downscaled copy is enough). The background
 * is the colour of the corners; a row or column counts as content once a couple of pixels (at least 1 % of it) differ
 * clearly from that colour, so dust does not stop the scan but a line does. Content touching an edge means no crop on
 * that side. Pure: no canvas, no DOM.
 */
export function detectCrop(rgba: ArrayLike<number>, width: number, height: number, opts: CropOptions = {}): Insets {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 3 || height < 3 || rgba.length < width * height * 4) return NO_CROP;
  const tol = opts.tolerance ?? 24;
  const maxCrop = opts.maxCrop ?? 0.15;
  const px = (x: number, y: number): Rgb => {
    const i = (y * width + x) * 4;
    return [rgba[i] as number, rgba[i + 1] as number, rgba[i + 2] as number];
  };
  const bg = background(px, width, height, tol);
  if (!bg) return NO_CROP;
  const differs = (x: number, y: number) => {
    const [r, g, b] = px(x, y);
    return Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) > tol;
  };
  const need = (length: number) => Math.max(2, Math.ceil(length * 0.01));
  const rowHasContent = (y: number) => {
    let n = 0;
    for (let x = 0; x < width; x++) if (differs(x, y) && ++n >= need(width)) return true;
    return false;
  };

  let top = 0;
  while (top < height && !rowHasContent(top)) top++;
  if (top === height) return NO_CROP; // nothing differs from the background: nothing to keep
  let bottom = height - 1;
  while (bottom > top && !rowHasContent(bottom)) bottom--;

  const rows = bottom - top + 1;
  const colHasContent = (x: number) => {
    let n = 0;
    for (let y = top; y <= bottom; y++) if (differs(x, y) && ++n >= need(rows)) return true;
    return false;
  };
  let left = 0;
  while (left < width && !colHasContent(left)) left++;
  let right = width - 1;
  while (right > left && !colHasContent(right)) right--;

  const cap = (f: number) => Math.min(Math.max(f, 0), maxCrop);
  const horizontalOnly = opts.sides === 'horizontal';
  return {
    left: cap(left / width),
    right: cap((width - 1 - right) / width),
    top: horizontalOnly ? 0 : cap(top / height),
    bottom: horizontalOnly ? 0 : cap((height - 1 - bottom) / height),
  };
}

/** Insets that cut nothing (or less than a pixel's worth): rendering skips the wrapper then. */
export const isNoCrop = (i: Insets): boolean => i.left + i.right + i.top + i.bottom < 0.002;
