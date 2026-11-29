import { describe, expect, it } from 'vitest';
import { detectCrop, NO_CROP, type Insets } from './crop';

const W = 100;
const H = 100;

type Box = { x0: number; y0: number; x1: number; y1: number };

/** An RGBA image: `bg` everywhere, `fg` inside each box. */
function image(boxes: Box[], opts: { w?: number; h?: number; bg?: [number, number, number]; fg?: [number, number, number]; specks?: [number, number][] } = {}): { data: Uint8ClampedArray; w: number; h: number } {
  const w = opts.w ?? W;
  const h = opts.h ?? H;
  const bg = opts.bg ?? [255, 255, 255];
  const fg = opts.fg ?? [20, 20, 20];
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = boxes.some((b) => x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) || (opts.specks ?? []).some(([sx, sy]) => sx === x && sy === y);
      const c = inside ? fg : bg;
      data.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
    }
  }
  return { data, w, h };
}

const crop = (img: ReturnType<typeof image>, opts?: Parameters<typeof detectCrop>[3]): Insets => detectCrop(img.data, img.w, img.h, opts);
const near = (a: number, b: number) => expect(a).toBeCloseTo(b, 2);

describe('detectCrop', () => {
  it('finds the margins of a white-bordered page', () => {
    const c = crop(image([{ x0: 10, y0: 5, x1: 90, y1: 95 }]));
    near(c.left, 0.1);
    near(c.right, 0.1);
    near(c.top, 0.05);
    near(c.bottom, 0.05);
  });

  it('works on uneven margins', () => {
    const c = crop(image([{ x0: 4, y0: 12, x1: 97, y1: 80 }]));
    near(c.left, 0.04);
    near(c.right, 0.03);
    near(c.top, 0.12);
    near(c.bottom, 0.2 - 0.05); // 20 rows of margin at the bottom, capped at the default 15 %
  });

  it('crops nothing when the content already touches every edge', () => {
    expect(crop(image([{ x0: 0, y0: 0, x1: W, y1: H }]))).toEqual(NO_CROP);
  });

  it('uses the corner colour as the background: a black-bordered page is cropped too', () => {
    const c = crop(image([{ x0: 10, y0: 10, x1: 90, y1: 90 }], { bg: [0, 0, 0], fg: [230, 230, 230] }));
    near(c.left, 0.1);
    near(c.top, 0.1);
  });

  it('a page whose content touches only one edge is cropped on the other sides', () => {
    const c = crop(image([{ x0: 0, y0: 10, x1: 90, y1: 90 }]));
    expect(c.left).toBe(0);
    near(c.right, 0.1);
    near(c.top, 0.1);
    near(c.bottom, 0.1);
  });

  it('never crops more than maxCrop on a side (default 15 %), so a mostly empty page cannot lose its content', () => {
    const c = crop(image([{ x0: 40, y0: 40, x1: 60, y1: 60 }]));
    expect(Math.max(c.left, c.right, c.top, c.bottom)).toBeLessThanOrEqual(0.15 + 1e-9);
    const loose = crop(image([{ x0: 40, y0: 40, x1: 60, y1: 60 }]), { maxCrop: 0.3 });
    near(loose.left, 0.3);
  });

  it('a solid image has no content to find and is left alone', () => {
    expect(crop(image([]))).toEqual(NO_CROP);
    expect(crop(image([{ x0: 0, y0: 0, x1: W, y1: H }], { fg: [255, 255, 255] }))).toEqual(NO_CROP);
  });

  it('ignores a speck or two in the margin (scanner dust), but not a real line', () => {
    const dusty = image([{ x0: 10, y0: 10, x1: 90, y1: 90 }], { specks: [[3, 50], [50, 2]] });
    const c = crop(dusty);
    near(c.left, 0.1);
    near(c.top, 0.1);
    const line = image([{ x0: 10, y0: 10, x1: 90, y1: 90 }, { x0: 3, y0: 0, x1: 4, y1: H }]);
    near(crop(line).left, 0.03);
  });

  it('a small difference from the background is not content (tolerance), a clear one is', () => {
    const faint = image([{ x0: 10, y0: 10, x1: 90, y1: 90 }, { x0: 0, y0: 0, x1: 100, y1: 5 }], { fg: [20, 20, 20] });
    // a faint grey band along the top, 10 levels from white, is background noise
    for (let x = 0; x < W; x++) for (let y = 0; y < 5; y++) faint.data.set([245, 245, 245, 255], (y * W + x) * 4);
    near(crop(faint).top, 0.1);
  });

  it('corners that disagree mean there is no safe background: nothing is cropped', () => {
    const img = image([{ x0: 10, y0: 10, x1: 90, y1: 90 }]);
    img.data.set([0, 0, 0, 255], 0); // top-left corner black
    img.data.set([0, 0, 0, 255], (W - 1) * 4); // top-right corner black
    img.data.set([128, 128, 128, 255], ((H - 1) * W) * 4); // bottom-left grey
    expect(crop(img)).toEqual(NO_CROP);
  });

  it('sides: "horizontal" crops left and right only, leaving top and bottom at zero', () => {
    const c = crop(image([{ x0: 10, y0: 5, x1: 90, y1: 95 }]), { sides: 'horizontal' });
    near(c.left, 0.1);
    near(c.right, 0.1);
    expect(c.top).toBe(0);
    expect(c.bottom).toBe(0);
  });

  it('handles non-square images: insets are fractions of each dimension', () => {
    const c = crop(image([{ x0: 20, y0: 5, x1: 160, y1: 45 }], { w: 200, h: 50 }));
    near(c.left, 0.1);
    near(c.right, 0.15); // 20 % of margin, capped
    near(c.top, 0.1);
    near(c.bottom, 0.1);
  });

  it('returns zero for degenerate input instead of throwing', () => {
    expect(detectCrop(new Uint8ClampedArray(0), 0, 0)).toEqual(NO_CROP);
    expect(detectCrop(new Uint8ClampedArray(8), 2, 1)).toEqual(NO_CROP);
    expect(detectCrop(new Uint8ClampedArray(16), 10, 10)).toEqual(NO_CROP); // buffer shorter than the size says
  });

  it('a dark frame around a light page is the background (the corners say so) and is cut off', () => {
    const framed = image([{ x0: 0, y0: 0, x1: W, y1: 2 }, { x0: 0, y0: 98, x1: W, y1: H }, { x0: 0, y0: 0, x1: 2, y1: H }, { x0: 98, y0: 0, x1: W, y1: H }]);
    const c = crop(framed);
    near(c.left, 0.02);
    near(c.top, 0.02);
  });
});
