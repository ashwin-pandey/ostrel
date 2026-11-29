import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

/** sha256 of the bytes, as 64 lowercase hex characters. Used as a repository's `signingKey`. */
export function fingerprint(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

/** Standard base64 with padding. Built in slices so a multi-megabyte input never builds one huge string by appends. */
export function bytesToBase64(bytes: Uint8Array): string {
  const SLICE = 0x6000; // a multiple of 3, small enough for String.fromCharCode.apply
  let s = '';
  for (let i = 0; i < bytes.length; i += SLICE) s += String.fromCharCode.apply(null, bytes.subarray(i, i + SLICE) as unknown as number[]);
  return btoa(s);
}

/**
 * Strict standard base64: only A-Z a-z 0-9 + /, length a multiple of 4, and `=` only as one or two padding characters
 * at the very end. A linear scan: a regular expression with a repeated group overflows the JavaScript stack on inputs
 * of a few megabytes (6 MB failed), and payloads here reach 20 MB.
 */
export function isBase64(s: string): boolean {
  const n = s.length;
  if (n % 4 !== 0) return false;
  let end = n;
  if (n > 0 && s.charCodeAt(n - 1) === 61) end = s.charCodeAt(n - 2) === 61 ? n - 2 : n - 1;
  for (let i = 0; i < end; i++) {
    const c = s.charCodeAt(i);
    const ok = (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 43 || c === 47;
    if (!ok) return false;
  }
  return true;
}

/** Strict standard base64 (padded, no whitespace). Throws on anything else. */
export function base64ToBytes(b64: string): Uint8Array {
  if (!isBase64(b64)) throw new Error('invalid base64');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
