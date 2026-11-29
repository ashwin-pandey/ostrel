// Dev tool: visible demo pages and covers for the demo server (the fake site itself serves 1x1 transparent pixels, which
// show as a black page in the reader). Pure Node, no dependencies: a PNG is a few chunks plus zlib.
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Uint8Array) => {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
};

// 5x7 digits, one row per string
const FONT: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

const PALETTE: [number, number, number][] = [
  [0xd9, 0x52, 0x2b],
  [0xff, 0xc1, 0x1f],
  [0x2f, 0x6f, 0x8f],
  [0x5b, 0x8c, 0x5a],
  [0x8a, 0x5a, 0x9c],
  [0xe8, 0x76, 0x4f],
];

/** A `width` x `height` PNG: a coloured page with a border and the number drawn large in the middle. */
export function demoImage(label: number, width: number, height: number): Buffer {
  const [r, g, b] = PALETTE[Math.abs(label) % PALETTE.length]!;
  const digits = String(Math.abs(label)).split('');
  const cell = Math.floor(Math.min(width / (digits.length * 6 + 1), height / 12));
  const textW = digits.length * 6 * cell - cell;
  const x0 = Math.floor((width - textW) / 2);
  const y0 = Math.floor((height - 7 * cell) / 2);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    const base = y * (1 + width * 3);
    rows[base] = 0;
    for (let x = 0; x < width; x++) {
      let px: [number, number, number] = [r, g, b];
      const border = x < 8 || y < 8 || x >= width - 8 || y >= height - 8;
      if (border) px = [0xfb, 0xfa, 0xf7];
      const dx = x - x0;
      const dy = y - y0;
      if (dx >= 0 && dy >= 0 && dy < 7 * cell && dx < textW) {
        const d = Math.floor(dx / (6 * cell));
        const cx = Math.floor((dx % (6 * cell)) / cell);
        const cy = Math.floor(dy / cell);
        if (cx < 5 && FONT[digits[d]!]![cy]![cx] === '1') px = [0xfb, 0xfa, 0xf7];
      }
      rows[base + 1 + x * 3] = px[0];
      rows[base + 2 + x * 3] = px[1];
      rows[base + 3 + x * 3] = px[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}
