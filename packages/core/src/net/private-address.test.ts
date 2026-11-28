import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isPrivateAddress } from './private-address';

const table = JSON.parse(readFileSync(new URL('../../../shared/fixtures/private-addresses.json', import.meta.url), 'utf8')) as { ip: string; private: boolean }[];

describe('isPrivateAddress', () => {
  it('matches every row of private-addresses.json', () => {
    expect(table.length).toBeGreaterThan(60);
    const wrong = table.filter((r) => isPrivateAddress(r.ip) !== r.private).map((r) => r.ip);
    expect(wrong).toEqual([]);
  });

  it('the table covers both families, embedded forms and both outcomes', () => {
    expect(table.some((r) => r.ip.includes(':') && r.private)).toBe(true);
    expect(table.some((r) => r.ip.includes(':') && !r.private)).toBe(true);
    expect(table.some((r) => !r.ip.includes(':') && r.private)).toBe(true);
    expect(table.some((r) => !r.ip.includes(':') && !r.private)).toBe(true);
    for (const needle of ['::ffff:', '64:ff9b::', '2002:']) expect(table.some((r) => r.ip.startsWith(needle))).toBe(true);
  });

  it('fails closed: zone ids, brackets, whitespace and junk count as private', () => {
    for (const ip of ['fe80::1%en0', '[::1]', ' 8.8.8.8', '8.8.8.8 ', '8.8.8.8/32', '1:2:3:4:5:6:7:8:9', ':::', '1::2::3', '::g']) expect(isPrivateAddress(ip), ip).toBe(true);
  });

  it('is case-insensitive for hex digits', () => {
    expect(isPrivateAddress('FE80::1')).toBe(true);
    expect(isPrivateAddress('2606:4700::ABCD')).toBe(false);
  });
});
