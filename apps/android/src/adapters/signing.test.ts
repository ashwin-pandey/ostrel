import { describe, expect, it } from 'vitest';
import { createInstallStatus, type ProvisioningInfo, type SigningPlugin } from './signing';

const HOUR = 3_600_000;
const NOW = new Date('2026-12-01T12:00:00Z');
const plugin = (info: unknown | Error): SigningPlugin => ({
  getProvisioningInfo: async () => {
    if (info instanceof Error) throw info;
    return info as ProvisioningInfo;
  },
});
const run = (info: unknown | Error) => createInstallStatus({ plugin: plugin(info), now: () => NOW })();
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

describe('createInstallStatus', () => {
  it('is null for a build with no profile', async () => {
    expect(await run({ present: false, firstSeenAt: at(-HOUR) })).toBeNull();
  });

  it('is null when the plugin fails or answers nonsense', async () => {
    expect(await run(new Error('no plugin'))).toBeNull();
    expect(await run(null)).toBeNull();
    expect(await run({ present: 'yes' })).toBeNull();
  });

  it('counts down from the profile expiry', async () => {
    const s = await run({ present: true, expiresAt: at(30 * HOUR), createdAt: at(-138 * HOUR) });
    expect(s).toEqual({ level: 'soon', remainingMs: 30 * HOUR, installedAt: NOW.getTime() - 138 * HOUR, expiresAt: NOW.getTime() + 30 * HOUR, method: 'profile' });
  });

  it('uses the creation date plus 7 days when the profile has no expiry, then the first run date', async () => {
    expect((await run({ present: true, createdAt: at(-6 * 24 * HOUR) }))?.method).toBe('stored');
    const first = await run({ present: true, firstSeenAt: at(-24 * HOUR) });
    expect(first).toMatchObject({ method: 'stored', remainingMs: 6 * 24 * HOUR, level: 'ok' });
  });

  it('is unknown when the profile is present but says nothing usable', async () => {
    expect(await run({ present: true })).toMatchObject({ level: 'unknown', method: 'unknown' });
  });

  it('never passes on a team id, bundle id or Apple Account, even if the plugin sent them', async () => {
    const s = await run({ present: true, expiresAt: at(72 * HOUR), TeamIdentifier: 'ABCDE12345', teamId: 'ABCDE12345', bundleId: 'dev.example.app', appleAccount: 'me@example.invalid', name: 'Profile' });
    expect(Object.keys(s ?? {}).sort()).toEqual(['expiresAt', 'installedAt', 'level', 'method', 'remainingMs']);
    const text = JSON.stringify(s);
    for (const secret of ['ABCDE12345', 'dev.example.app', 'example.invalid', 'Profile']) expect(text).not.toContain(secret);
  });
});
