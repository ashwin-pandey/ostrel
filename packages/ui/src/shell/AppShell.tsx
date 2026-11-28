import { Outlet } from 'react-router';
import { ErrorBoundary } from './ErrorBoundary';
import { TabBar } from './TabBar';

/** Screen area above the floating tab bar. A crash in a screen shows the error screen, not a blank page. */
export function AppShell() {
  return (
    <div className="app-shell">
      <div className="app-shell__body">
        <ErrorBoundary>
          <Outlet />
        </ErrorBoundary>
      </div>
      <TabBar />
    </div>
  );
}
