// How long this install will keep opening. A sideloaded build stops opening when its provisioning profile
// expires, so the answer is shown to the owner on demand and drives a banner for everyone. Pure: the dates come from
// the native side (apps/mobile/ios, SigningPlugin) and carry no Apple Account, team id or bundle id.

/** A free Apple ID profile lasts 7 days (docs/SPIKE_RESULTS.md, E5). */
export const PROFILE_VALID_MS = 7 * 24 * 60 * 60 * 1000;
export const SOON_MS = 48 * 60 * 60 * 1000;
export const CRITICAL_MS = 12 * 60 * 60 * 1000;

export type InstallStatus = {
  level: 'ok' | 'soon' | 'critical' | 'unknown';
  remainingMs: number | null;
  installedAt: number | null;
  expiresAt: number | null;
  /** Where the expiry came from: the install profile, an estimate from the stored install date, or nowhere. */
  method: 'profile' | 'stored' | 'unknown';
};

const time = (iso: string | null): number | null => {
  if (iso === null) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** `expiresAt` comes from the profile, `signedAt` from the profile's creation date or the first run on this install. */
export function computeInstallStatus(now: Date, info: { expiresAt: string | null; signedAt: string | null }): InstallStatus {
  const signed = time(info.signedAt);
  const fromProfile = time(info.expiresAt);
  const expiresAt = fromProfile ?? (signed === null ? null : signed + PROFILE_VALID_MS);
  if (expiresAt === null) return { level: 'unknown', remainingMs: null, installedAt: signed, expiresAt: null, method: 'unknown' };
  const remainingMs = Math.max(0, expiresAt - now.getTime());
  const level = remainingMs < CRITICAL_MS ? 'critical' : remainingMs < SOON_MS ? 'soon' : 'ok';
  return { level, remainingMs, installedAt: signed, expiresAt, method: fromProfile === null ? 'stored' : 'profile' };
}

/** The one local notification: this long before the profile expires. */
export const REMINDER_LEAD_MS = 24 * 60 * 60 * 1000;
/** Never sooner than this from now, and not at all with less than this left (the banner covers the end). */
export const REMINDER_MIN_DELAY_MS = 10 * 60 * 1000;

export type ExpiryReminder = { fireAt: number; expiresAt: number };

/**
 * When to remind: `REMINDER_LEAD_MS` before the expiry; if that moment has passed, shortly from now; never when the
 * expiry is unknown, past, or too close for a reminder to help. The plan holds times only.
 */
export function planExpiryReminder(now: Date, status: InstallStatus): ExpiryReminder | null {
  if (status.expiresAt === null) return null;
  const t = now.getTime();
  if (status.expiresAt - t < REMINDER_MIN_DELAY_MS) return null;
  return { fireAt: Math.max(status.expiresAt - REMINDER_LEAD_MS, t + REMINDER_MIN_DELAY_MS), expiresAt: status.expiresAt };
}
