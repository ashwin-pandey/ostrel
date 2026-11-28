import * as ed from '@noble/ed25519';
import { sha512 } from '@noble/hashes/sha2.js';
import { base64ToBytes, signedMessage } from '@ostrel/shared';

ed.hashes.sha512 = sha512;

/** Verifies an ed25519 signature. Never throws: any malformed input is simply "not valid". */
export function verifyPackageSignature(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  try {
    if (publicKey.length !== 32 || signature.length !== 64) return false;
    return ed.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}

/** Verifies an index entry's signature over `signedMessage(id, version, sha256)`. */
export function verifyIndexSource(
  publicKey: Uint8Array,
  source: { id: string; version: number; sha256: string; signature: string },
): boolean {
  try {
    return verifyPackageSignature(publicKey, signedMessage(source.id, source.version, source.sha256), base64ToBytes(source.signature));
  } catch {
    return false;
  }
}

/** A repository may only be refreshed when it still serves the key that was pinned (Komikku's canBeRefreshedTo). */
export function canRefreshTo(savedSigningKey: string, fetchedSigningKey: string): boolean {
  return savedSigningKey === fetchedSigningKey;
}
