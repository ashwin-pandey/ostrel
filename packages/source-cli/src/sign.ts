import { signPackage } from '@ostrel/core/testing/fixtures';

/** base64 ed25519 signature over the shared signed message for (id, version, sha256 of the zip). */
export function sign(privateKey: Uint8Array, id: string, version: number, sha256: string): string {
  return signPackage(privateKey, id, version, sha256);
}
