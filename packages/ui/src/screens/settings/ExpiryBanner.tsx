import { formatRemaining } from './format-remaining';
import { useInstallStatus } from './queries';

/**
 * Shown to everyone, whatever the owner toggle says: an expired build stops opening and that must never be silent.
 * It appears only when the expiry is near and known.
 */
export function ExpiryBanner() {
  const status = useInstallStatus();
  const info = status.data;
  if (!info || (info.level !== 'soon' && info.level !== 'critical') || info.remainingMs === null) return null;
  const critical = info.level === 'critical';
  return (
    <div className={`expiry-banner note ${critical ? 'note--err' : 'note--warn'}`} role={critical ? 'alert' : 'status'}>
      <span>This install expires in {formatRemaining(info.remainingMs)}. Refresh it before then, or the app will stop opening.</span>
    </div>
  );
}
