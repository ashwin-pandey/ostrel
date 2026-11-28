import { describe, expect, it } from 'vitest';
import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha2.js';
import { base64ToBytes, bytesToBase64, parseRepoIndex, signedMessage } from '@ostrel/shared';
import { buildPackage, buildRepo, makeKeyPair } from '../testing/fixtures';
import { canRefreshTo, verifyIndexSource, verifyPackageSignature } from './signing';

ed.hashes.sha512 = sha512;

const keys = makeKeyPair(new Uint8Array(32).fill(3));
const HEX = 'cd'.repeat(32);
const sign = (id: string, version: number, hex: string) => ed.sign(signedMessage(id, version, hex), keys.privateKey);

describe('verifyPackageSignature', () => {
  it('a valid signature verifies', () => {
    expect(verifyPackageSignature(keys.publicKey, signedMessage('com.example.x', 1, HEX), sign('com.example.x', 1, HEX))).toBe(true);
  });

  it('a tampered sha256 fails', () => {
    const sig = sign('com.example.x', 1, HEX);
    expect(verifyPackageSignature(keys.publicKey, signedMessage('com.example.x', 1, 'ce'.repeat(32)), sig)).toBe(false);
  });

  it('a signature over a different id fails', () => {
    const sig = sign('com.example.y', 1, HEX);
    expect(verifyPackageSignature(keys.publicKey, signedMessage('com.example.x', 1, HEX), sig)).toBe(false);
  });

  it('a signature over a different version fails', () => {
    const sig = sign('com.example.x', 2, HEX);
    expect(verifyPackageSignature(keys.publicKey, signedMessage('com.example.x', 1, HEX), sig)).toBe(false);
  });

  it('a 63-byte signature returns false without throwing', () => {
    const sig = sign('com.example.x', 1, HEX).slice(0, 63);
    expect(verifyPackageSignature(keys.publicKey, signedMessage('com.example.x', 1, HEX), sig)).toBe(false);
  });

  it('a 31-byte public key returns false without throwing', () => {
    const msg = signedMessage('com.example.x', 1, HEX);
    expect(verifyPackageSignature(keys.publicKey.slice(0, 31), msg, sign('com.example.x', 1, HEX))).toBe(false);
  });

  it('a different key fails', () => {
    const other = makeKeyPair(new Uint8Array(32).fill(4));
    const msg = signedMessage('com.example.x', 1, HEX);
    expect(verifyPackageSignature(other.publicKey, msg, sign('com.example.x', 1, HEX))).toBe(false);
  });
});

describe('verifyIndexSource', () => {
  const manifest = (id: string) => ({ id, name: id, version: 1, sdk: 1, contentWarning: 'safe', domains: [], permissions: [], sources: [{ key: 'm', name: id, lang: 'en' }] });

  it('accepts a buildRepo signature and rejects a swapped signature from another source', () => {
    const repo = buildRepo({
      name: 'R',
      keys,
      packages: [buildPackage({ manifest: manifest('com.example.a'), code: 'a' }), buildPackage({ manifest: manifest('com.example.b'), code: 'b' })],
    });
    const [a, b] = parseRepoIndex(repo.index).sources;
    expect(verifyIndexSource(keys.publicKey, a!)).toBe(true);
    expect(verifyIndexSource(keys.publicKey, b!)).toBe(true);
    expect(verifyIndexSource(keys.publicKey, { ...a!, signature: b!.signature })).toBe(false);
  });

  it('returns false for malformed base64 or a short signature without throwing', () => {
    const src = { id: 'com.example.x', version: 1, sha256: HEX };
    expect(verifyIndexSource(keys.publicKey, { ...src, signature: '!!!not base64' })).toBe(false);
    expect(verifyIndexSource(keys.publicKey, { ...src, signature: bytesToBase64(new Uint8Array(10)) })).toBe(false);
    expect(base64ToBytes(bytesToBase64(sign('com.example.x', 1, HEX))).length).toBe(64);
  });
});

describe('canRefreshTo', () => {
  it('is true for equal keys and false for different keys', () => {
    expect(canRefreshTo(keys.signingKey, keys.signingKey)).toBe(true);
    expect(canRefreshTo(keys.signingKey, makeKeyPair().signingKey)).toBe(false);
  });
});
