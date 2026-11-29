import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64, isBase64 } from './fingerprint';

// The accept/reject table of the regex this replaced: /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const OLD = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const VALID = ['', 'QQ==', 'QUI=', 'QUJD', 'QUJDRA==', 'QUJDREU=', 'AAAA', '++++', '////', 'a+/Z', 'QR==' /* non-zero trailing bits, as before */, 'AAAAAAAA', 'SGVsbG8gV29ybGQ='];
const INVALID = [
  'Q', 'QQ', 'QQ=', 'QQ===', 'QUI', 'QUJ', '=', '==', '===', '====', 'Q===', '=QQQ', 'QQ=Q', 'Q=Q=', 'QU=I', '=A==', 'AA=A', // padding or length wrong
  'QU JD', ' QUJD', 'QUJD ', 'QUJD\n', 'QU\nJD', '\tQUJD', // whitespace
  'QU-D', 'QU_D', 'QU-_', '-_-_', // url-safe alphabet is not accepted
  'QUJé', '\u0000AAA', 'QUJＡ', // other characters
  'QUJDQQ==QUJD', 'QUJD====', 'QQ==QQ==', // padding in the middle or too much
];

describe('isBase64 and base64ToBytes', () => {
  it('accepts every valid example, and the old regex agrees', () => {
    for (const s of VALID) {
      expect(isBase64(s), s).toBe(true);
      expect(OLD.test(s), `old ${s}`).toBe(true);
      expect(() => base64ToBytes(s), s).not.toThrow();
    }
  });

  it('rejects every invalid example, and the old regex agrees', () => {
    for (const s of INVALID) {
      expect(isBase64(s), JSON.stringify(s)).toBe(false);
      expect(OLD.test(s), `old ${JSON.stringify(s)}`).toBe(false);
      expect(() => base64ToBytes(s), JSON.stringify(s)).toThrow('invalid base64');
    }
  });

  it('agrees with the old regex on every string of up to 4 characters over a small alphabet', () => {
    const alphabet = ['A', 'Z', 'a', 'z', '0', '9', '+', '/', '=', '-', ' '];
    const all: string[] = [''];
    let layer: string[] = [''];
    for (let len = 1; len <= 4; len++) {
      layer = layer.flatMap((p) => alphabet.map((c) => p + c));
      all.push(...layer);
    }
    expect(all.length).toBeGreaterThan(15_000);
    for (const s of all) expect(isBase64(s), JSON.stringify(s)).toBe(OLD.test(s));
  });

  it('padding is allowed only as one or two trailing characters of the last group', () => {
    expect(isBase64('AA==')).toBe(true);
    expect(isBase64('AAA=')).toBe(true);
    expect(isBase64('A===')).toBe(false);
    expect(isBase64('=AAA')).toBe(false);
    expect(isBase64('AA==AAAA')).toBe(false);
  });

  it('decodes known values', () => {
    expect(Array.from(base64ToBytes('QUJD'))).toEqual([65, 66, 67]);
    expect(Array.from(base64ToBytes('QQ=='))).toEqual([65]);
    expect(base64ToBytes('')).toEqual(new Uint8Array());
  });

  it('round-trips every length from 0 to 40 and all 256 byte values', () => {
    for (let n = 0; n <= 40; n++) {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256);
      expect(base64ToBytes(bytesToBase64(b))).toEqual(b);
    }
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(bytesToBase64(all)).toBe(Buffer.from(all).toString('base64'));
    expect(base64ToBytes(bytesToBase64(all))).toEqual(all);
  });

  it('handles 10 MB and 20 MB payloads (the old regex overflowed the stack at 6 MB)', () => {
    for (const mb of [10, 20]) {
      const bytes = Uint8Array.from({ length: mb * 1024 * 1024 + 1 }, (_, i) => (i * 31) % 251); // not a multiple of 3: exercises padding
      const text = bytesToBase64(bytes);
      expect(text).toBe(Buffer.from(bytes).toString('base64'));
      expect(isBase64(text)).toBe(true);
      const back = base64ToBytes(text);
      expect(back.length).toBe(bytes.length);
      expect(back[back.length - 1]).toBe(bytes[bytes.length - 1]);
      expect(Buffer.from(back).equals(Buffer.from(bytes))).toBe(true);
    }
  }, 60_000);

  it('rejects one bad character hidden deep in a 20 MB string, quickly', () => {
    const good = Buffer.alloc(20 * 1024 * 1024).toString('base64');
    const bad = `${good.slice(0, 15_000_000)}-${good.slice(15_000_001)}`;
    const t = Date.now();
    expect(isBase64(bad)).toBe(false);
    expect(Date.now() - t).toBeLessThan(2_000);
  }, 30_000);
});
