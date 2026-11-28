import { describe, expect, it } from 'vitest';
import { base64ToBytes, bytesToBase64, fingerprint } from './fingerprint';

describe('fingerprint', () => {
  it('is the sha256 hex of the bytes (known vector for empty input)', () => {
    expect(fingerprint(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
  it('is a stable 64-char lowercase hex string', () => {
    const f = fingerprint(new Uint8Array(32).fill(7));
    expect(f).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprint(new Uint8Array(32).fill(7))).toBe(f);
  });
  it('base64 round-trips bytes', () => {
    const bytes = Uint8Array.from([0, 1, 2, 250, 251, 255]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
  });
  it('base64ToBytes throws on invalid input', () => {
    expect(() => base64ToBytes('!!!not base64!!!')).toThrow();
  });
});
