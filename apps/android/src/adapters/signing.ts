import { registerPlugin } from '@capacitor/core';
import { computeInstallStatus, type InstallStatus } from '@ostrel/core';

/**
 * The native `Signing` plugin (ios/App/App/SigningPlugin.swift). It returns dates only; whatever else a plugin
 * returned would be ignored here, so a team id or bundle id could not reach a screen even if one were added by mistake.
 */
export type ProvisioningInfo = {
  /** True when the build carries an install profile (a sideloaded build). False for the simulator and the App Store. */
  present: boolean;
  expiresAt?: string;
  createdAt?: string;
  /** The first time this install asked, kept natively. */
  firstSeenAt?: string;
};

export interface SigningPlugin {
  getProvisioningInfo(): Promise<ProvisioningInfo>;
}

export const Signing = registerPlugin<SigningPlugin>('Signing');

export type InstallStatusInfo = InstallStatus;

/**
 * `Platform.installStatus` for iOS: `null` when the build has no profile (nothing to show), otherwise the countdown.
 * The expiry is the profile's own; the creation date (or the first run) stands in if the profile has none.
 */
export function createInstallStatus(opts: { plugin?: SigningPlugin; now?: () => Date } = {}): () => Promise<InstallStatusInfo | null> {
  const plugin = opts.plugin ?? Signing;
  const now = opts.now ?? (() => new Date());
  return async () => {
    let info: ProvisioningInfo;
    try {
      info = await plugin.getProvisioningInfo();
    } catch {
      return null; // not being able to ask is the same as having nothing to show
    }
    if (info?.present !== true) return null;
    const str = (v: unknown) => (typeof v === 'string' ? v : null);
    const status = computeInstallStatus(now(), { expiresAt: str(info.expiresAt), signedAt: str(info.createdAt) ?? str(info.firstSeenAt) });
    // Rebuilt field by field: nothing else the plugin sent is passed on.
    return { level: status.level, remainingMs: status.remainingMs, installedAt: status.installedAt, expiresAt: status.expiresAt, method: status.method };
  };
}
