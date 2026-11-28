import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { makeKeyPair, type KeyPair } from '@ostrel/core/testing/fixtures';
import { CliError } from './errors';

/** Writes a new private key (32 raw bytes, mode 0600, never overwriting) and returns the public values to publish. */
export function keygen(outFile: string): { publicKeyB64: string; signingKey: string } {
  const keys = makeKeyPair();
  try {
    writeFileSync(outFile, keys.privateKey, { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw new CliError(`${outFile} already exists; refusing to overwrite a key`);
    throw e;
  }
  chmodSync(outFile, 0o600); // the umask may have narrowed it, never widened
  return { publicKeyB64: keys.publicKeyB64, signingKey: keys.signingKey };
}

export function loadKeyPair(keyFile: string): KeyPair {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(keyFile));
  } catch {
    throw new CliError(`cannot read the key file ${keyFile}`);
  }
  if (bytes.length !== 32) throw new CliError(`${keyFile} is not a 32-byte private key (it has ${bytes.length} bytes)`);
  return makeKeyPair(bytes);
}
