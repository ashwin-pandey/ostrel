import { describe, expect, it } from 'vitest';
import { BlockedAddressError } from '@ostrel/core';
import { planConnection } from './address';

describe('planConnection', () => {
  it('a host resolving to a private address is blocked', async () => {
    await expect(planConnection('a.example.invalid', async () => ['10.0.0.5'])).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('blocks when any one of several addresses is private', async () => {
    await expect(planConnection('a.example.invalid', async () => ['8.8.8.8', '192.168.1.10'])).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('a NAT64-embedded private IPv4 is blocked', async () => {
    await expect(planConnection('a.example.invalid', async () => ['64:ff9b::a00:1'])).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(planConnection('a.example.invalid', async () => ['::ffff:127.0.0.1'])).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('the validated address is the one returned, and the host is resolved exactly once', async () => {
    let calls = 0;
    const address = await planConnection('a.example.invalid', async (h) => {
      calls++;
      expect(h).toBe('a.example.invalid');
      return ['93.184.216.34', '2606:4700::1111'];
    });
    expect(address).toBe('93.184.216.34');
    expect(calls).toBe(1);
  });

  it('a rebinding resolver (public first time, private second) cannot matter: there is no second lookup', async () => {
    const answers = [['93.184.216.34'], ['127.0.0.1']];
    let calls = 0;
    const address = await planConnection('a.example.invalid', async () => answers[calls++] as string[]);
    expect(address).toBe('93.184.216.34');
    expect(calls).toBe(1);
  });

  it('no addresses, or a resolver failure, is an ordinary error and not a block', async () => {
    await expect(planConnection('a.example.invalid', async () => [])).rejects.toThrow(/resolve/);
    const err = await planConnection('a.example.invalid', async () => {
      throw new Error('ENOTFOUND');
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(BlockedAddressError);
  });

  it('IP literals go through the same check (localhost and loopback by the real resolver)', async () => {
    const { defaultResolve } = await import('./address');
    await expect(planConnection('localhost', defaultResolve)).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(planConnection('127.0.0.1', defaultResolve)).rejects.toBeInstanceOf(BlockedAddressError);
    await expect(planConnection('::1', defaultResolve)).rejects.toBeInstanceOf(BlockedAddressError);
  });
});
