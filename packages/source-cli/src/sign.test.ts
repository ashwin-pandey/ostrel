import { statSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as ed from '@noble/ed25519';
import { base64ToBytes, fingerprint, signedMessage } from '@ostrel/shared';
import { makeKeyPair } from '@ostrel/core/testing/fixtures';
import { describe, expect, it } from 'vitest';
import { keygen, loadKeyPair } from './keygen';
import { sign } from './sign';
import { tmp } from './testhelp';

const SHA = 'ab'.repeat(32);

describe('sign', () => {
  it('output verifies over the shared signed message', () => {
    const keys = makeKeyPair();
    const sig = sign(keys.privateKey, 'com.example.pk', 3, SHA);
    expect(ed.verify(base64ToBytes(sig), signedMessage('com.example.pk', 3, SHA), keys.publicKey)).toBe(true);
  });

  it('a signature for a different version, id or hash does not verify', () => {
    const keys = makeKeyPair();
    const sig = base64ToBytes(sign(keys.privateKey, 'com.example.pk', 3, SHA));
    expect(ed.verify(sig, signedMessage('com.example.pk', 4, SHA), keys.publicKey)).toBe(false);
    expect(ed.verify(sig, signedMessage('com.example.other', 3, SHA), keys.publicKey)).toBe(false);
    expect(ed.verify(sig, signedMessage('com.example.pk', 3, 'cd'.repeat(32)), keys.publicKey)).toBe(false);
  });
});

describe('keygen', () => {
  it('writes a 32-byte key with mode 0600 and the printed fingerprint equals fingerprint(publicKey)', () => {
    const file = join(tmp(), 'repo.key');
    const out = keygen(file);
    const bytes = new Uint8Array(readFileSync(file));
    expect(bytes).toHaveLength(32);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const pub = ed.getPublicKey(bytes);
    expect(out.signingKey).toBe(fingerprint(pub));
    expect(base64ToBytes(out.publicKeyB64)).toEqual(pub);
  });

  it('never overwrites an existing key file', () => {
    const file = join(tmp(), 'repo.key');
    keygen(file);
    const before = readFileSync(file);
    expect(() => keygen(file)).toThrow(/already exists/);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('loadKeyPair round-trips and rejects a file of the wrong size or a missing file', () => {
    const dir = tmp();
    const file = join(dir, 'k');
    const out = keygen(file);
    expect(loadKeyPair(file).signingKey).toBe(out.signingKey);
    writeFileSync(join(dir, 'short'), 'abc');
    expect(() => loadKeyPair(join(dir, 'short'))).toThrow(/32-byte/);
    expect(() => loadKeyPair(join(dir, 'nope'))).toThrow(/cannot read/);
  });
});
