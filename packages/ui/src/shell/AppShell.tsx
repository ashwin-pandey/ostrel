import { Outlet } from 'react-router';
import { OfflineBanner } from '../components/OfflineBanner';
import { ExpiryBanner } from '../screens/settings/ExpiryBanner';
import { ErrorBoundary } from './ErrorBoundary';
import { TabBar } from './TabBar';

/** Screen area above the floating tab bar. A crash in a screen shows the error screen, not a blank page. */
export function AppShell() {
  return (
    <div className="app-shell">
      <div className="app-shell__body" data-scroll-root>
        <ExpiryBanner />
        <OfflineBanner />
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </div>
      <TabBar />
    </div>
  );
}
