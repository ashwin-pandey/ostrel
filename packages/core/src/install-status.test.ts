import { describe, expect, it } from 'vitest';
import { computeInstallStatus, planExpiryReminder, PROFILE_VALID_MS, REMINDER_MIN_DELAY_MS } from './install-status';

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-01T12:00:00Z');
const inFuture = (ms: number) => new Date(NOW.getTime() + ms).toISOString();

describe('computeInstallStatus', () => {
  it('level is ok at 3 days, soon at 47 h, critical at 11 h', () => {
    expect(computeInstallStatus(NOW, { expiresAt: inFuture(72 * HOUR), signedAt: null }).level).toBe('ok');
    expect(computeInstallStatus(NOW, { expiresAt: inFuture(47 * HOUR), signedAt: null }).level).toBe('soon');
    expect(computeInstallStatus(NOW, { expiresAt: inFuture(11 * HOUR), signedAt: null }).level).toBe('critical');
  });

  it('the boundaries: exactly 48 h is ok, exactly 12 h is soon', () => {
    expect(computeInstallStatus(NOW, { expiresAt: inFuture(48 * HOUR), signedAt: null }).level).toBe('ok');
    expect(computeInstallStatus(NOW, { expiresAt: inFuture(12 * HOUR), signedAt: null }).level).toBe('soon');
  });

  it('uses the profile expiry when present and says so', () => {
    const s = computeInstallStatus(NOW, { expiresAt: inFuture(30 * HOUR), signedAt: inFuture(-100 * HOUR) });
    expect(s).toMatchObject({ method: 'profile', remainingMs: 30 * HOUR, expiresAt: NOW.getTime() + 30 * HOUR, installedAt: NOW.getTime() - 100 * HOUR });
  });

  it('falls back to signedAt plus 7 days when there is no profile expiry', () => {
    const signedAt = inFuture(-6 * 24 * HOUR);
    const s = computeInstallStatus(NOW, { expiresAt: null, signedAt });
    expect(s).toMatchObject({ method: 'stored', expiresAt: NOW.getTime() + 24 * HOUR, remainingMs: 24 * HOUR, level: 'soon' });
    expect(PROFILE_VALID_MS).toBe(7 * 24 * HOUR);
  });

  it('is unknown with neither a profile expiry nor a stored date', () => {
    expect(computeInstallStatus(NOW, { expiresAt: null, signedAt: null })).toEqual({ level: 'unknown', remainingMs: null, installedAt: null, expiresAt: null, method: 'unknown' });
  });

  it('an expired build is critical with nothing remaining, never negative', () => {
    const s = computeInstallStatus(NOW, { expiresAt: inFuture(-5 * HOUR), signedAt: null });
    expect(s).toMatchObject({ level: 'critical', remainingMs: 0 });
  });

  it('ignores a date that does not parse instead of guessing', () => {
    expect(computeInstallStatus(NOW, { expiresAt: 'not a date', signedAt: null }).level).toBe('unknown');
    expect(computeInstallStatus(NOW, { expiresAt: 'not a date', signedAt: inFuture(-24 * HOUR) })).toMatchObject({ method: 'stored' });
    expect(computeInstallStatus(NOW, { expiresAt: null, signedAt: 'garbage' }).level).toBe('unknown');
  });
});

describe('planExpiryReminder', () => {
  const plan = (expiresInHours: number | null) => {
    const status = expiresInHours === null ? computeInstallStatus(NOW, { expiresAt: null, signedAt: null }) : computeInstallStatus(NOW, { expiresAt: inFuture(expiresInHours * HOUR), signedAt: null });
    return planExpiryReminder(NOW, status);
  };

  it('is scheduled 24 h before the expiry', () => {
    expect(plan(100)).toEqual({ fireAt: NOW.getTime() + 76 * HOUR, expiresAt: NOW.getTime() + 100 * HOUR });
  });

  it('inside the last 24 h it fires 10 minutes from now instead of in the past', () => {
    expect(plan(10)).toEqual({ fireAt: NOW.getTime() + REMINDER_MIN_DELAY_MS, expiresAt: NOW.getTime() + 10 * HOUR });
  });

  it('is null with nothing known, once expired, and when under the minimum delay is left', () => {
    expect(plan(null)).toBeNull();
    expect(plan(-1)).toBeNull();
    expect(plan(5 / 60 / 1)).toBeNull(); // 5 minutes left
  });
});
