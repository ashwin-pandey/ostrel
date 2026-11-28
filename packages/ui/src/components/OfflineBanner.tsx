import { WifiOff } from 'lucide-react';
import { useOnline } from '../lib/connectivity';

/** Shown at the top of the app while the phone has no connection. The library and anything already saved still work. */
export function OfflineBanner() {
  if (useOnline()) return null;
  return (
    <div className="note note--info offline-banner" role="status">
      <WifiOff size={18} strokeWidth={1.5} aria-hidden="true" />
      <span>You&apos;re offline. Your library still opens; browsing and refreshing need a connection.</span>
    </div>
  );
}
