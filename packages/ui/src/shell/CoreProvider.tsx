import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createContext, useContext, useState, type ReactNode } from 'react';
import type { Core } from '@ostrel/core';

const CoreContext = createContext<Core | null>(null);

const newQueryClient = () =>
  new QueryClient({
    // Core errors are deterministic (a bad address, a failed check): the user retries, not a timer.
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } },
  });

/**
 * Gives every screen the one `Core` of the app and the query cache that sits on top of it.
 * Screens talk to `Core` only (never to ports or adapters).
 */
export function CoreProvider({ core, children }: { core: Core; children: ReactNode }) {
  const [client] = useState(newQueryClient);
  return (
    <CoreContext.Provider value={core}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </CoreContext.Provider>
  );
}

export function useCore(): Core {
  const core = useContext(CoreContext);
  if (!core) throw new Error('useCore must be used inside a CoreProvider');
  return core;
}
