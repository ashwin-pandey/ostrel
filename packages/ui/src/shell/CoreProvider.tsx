import { createContext, useContext, type ReactNode } from 'react';
import type { Core } from '@ostrel/core';

const CoreContext = createContext<Core | null>(null);

/** Gives every screen the one `Core` of the app. Screens talk to `Core` only (never to ports or adapters). */
export function CoreProvider({ core, children }: { core: Core; children: ReactNode }) {
  return <CoreContext.Provider value={core}>{children}</CoreContext.Provider>;
}

export function useCore(): Core {
  const core = useContext(CoreContext);
  if (!core) throw new Error('useCore must be used inside a CoreProvider');
  return core;
}
