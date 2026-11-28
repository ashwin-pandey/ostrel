import { useEffect, useRef, useSyncExternalStore } from 'react';
import { usePlatform } from '../platform/Platform';

export type ErrorKind = 'offline' | 'timeout' | 'blocked' | 'source' | 'unknown';

const BY_NAME: Record<string, ErrorKind> = {
  HttpTimeoutError: 'timeout',
  SandboxTimeout: 'timeout',
  BlockedAddressError: 'blocked',
  SourceResultError: 'source',
  SandboxError: 'source',
  SandboxMemory: 'source',
};

/**
 * What kind of problem an error from core is, from its name alone (the text can carry addresses and names from a
 * source and is never shown). Whether the phone is offline is not in the error: see `useErrorKind`.
 * Core's own classifier (T3.11 core part) replaces the table when it lands.
 */
export function classifyError(error: unknown): ErrorKind {
  return (error instanceof Error && BY_NAME[error.name]) || 'unknown';
}

export function useOnline(): boolean {
  const { connectivity } = usePlatform();
  return useSyncExternalStore(
    (notify) => connectivity.subscribe(() => notify()),
    () => connectivity.online(),
  );
}

/** While the phone is offline every failure reads as "offline", whatever the error was. */
export function useErrorKind(error: unknown): ErrorKind {
  const online = useOnline();
  return online ? classifyError(error) : 'offline';
}

/** Calls `retry` once each time the connection comes back, while `enabled` (something is showing as failed). */
export function useRetryOnReconnect(retry: () => void, enabled: boolean): void {
  const { connectivity } = usePlatform();
  const latest = useRef(retry);
  latest.current = retry;
  useEffect(() => {
    if (!enabled) return;
    return connectivity.subscribe((online) => {
      if (online) latest.current();
    });
  }, [connectivity, enabled]);
}
