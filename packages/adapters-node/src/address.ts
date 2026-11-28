import { lookup } from 'node:dns/promises';
import { BlockedAddressError, isPrivateAddress } from '@ostrel/core';

export type Resolver = (host: string) => Promise<string[]>;

/** Every A and AAAA record, in the order the system returns them. */
export const defaultResolve: Resolver = async (host) => (await lookup(host, { all: true, verbatim: true })).map((a) => a.address);

/**
 * Resolves `host` exactly once, refuses if ANY address is private, and returns the address to connect to.
 * The caller connects to this address (not to the name), so there is no second lookup an attacker could rebind.
 * IP literals pass through the same check.
 */
export async function planConnection(host: string, resolve: Resolver = defaultResolve): Promise<string> {
  let addresses: string[];
  try {
    addresses = await resolve(host);
  } catch (e) {
    throw new Error(`could not resolve ${host}: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
  }
  if (addresses.length === 0) throw new Error(`could not resolve ${host}: no addresses`);
  if (addresses.some(isPrivateAddress)) throw new BlockedAddressError(`${host} resolves to a private, loopback or reserved address`);
  return addresses[0] as string;
}
