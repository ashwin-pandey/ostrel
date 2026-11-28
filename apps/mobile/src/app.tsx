import { createStubCore, type Core } from '@ostrel/core';
import { AppRoutes, CoreProvider, ErrorBoundary } from '@ostrel/ui';
import { HashRouter } from 'react-router';

/**
 * The Core used by the app shell before the native adapters exist: the two lists that are implemented answer, and
 * every other method throws NotImplementedError. Task T2.8 (bootstrap) replaces this with the real core.
 */
export function createShellCore(): Core {
  return createStubCore({ repos: { list: async () => [] }, sources: { list: async () => [] } });
}

export function App({ core }: { core: Core }) {
  return (
    <ErrorBoundary>
      <CoreProvider core={core}>
        <HashRouter>
          <AppRoutes />
        </HashRouter>
      </CoreProvider>
    </ErrorBoundary>
  );
}
