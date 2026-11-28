/** Highest source SDK level this build understands. */
export const SUPPORTED_SDK = 1;

/**
 * The bytes an ed25519 package signature covers (amendments B):
 * `UTF8("reader-pkg-v1\n" + id + "\n" + version + "\n" + sha256HexOfZipBytes)`.
 * The prefix is a protocol constant and does not change with the product name.
 */
export function signedMessage(id: string, version: number, sha256Hex: string): Uint8Array {
  return new TextEncoder().encode(`reader-pkg-v1\n${id}\n${version}\n${sha256Hex}`);
}
