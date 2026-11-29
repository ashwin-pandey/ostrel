import { useEffect, useRef, useSyncExternalStore } from 'react';
import { classifyError as coreClassify, SOURCE_REFUSAL_CODES } from '@ostrel/core';
import { usePlatform } from '../platform/Platform';

export type ErrorKind = 'offline' | 'timeout' | 'blocked' | 'source' | 'unknown';

const BY_NAME: Record<string, ErrorKind> = {
  HttpTimeoutError: 'timeout',
  SandboxTimeout: 'timeout',
  BlockedAddressError: 'blocked',
  SourceResultError: 'source',
  SandboxError: 'source',
  SandboxMemory: 'source',
  SourceError: 'source',
};

/**
 * What kind of problem an error from core is. Core's classifier looks at the error's class (and its `cause`);
 * the name table is the fallback for an error that crossed a bridge and lost its class. The text is never shown
 * (it can carry addresses and names from a source). Whether the phone is offline is not in the error: see `useErrorKind`.
 */
export function classifyError(error: unknown): ErrorKind {
  const kind = coreClassify(error);
  if (kind !== 'unknown') return kind;
  // A source error that crossed a bridge and lost its class: the code still says the app refused the request.
  if (error instanceof Error && error.name === 'SourceError' && SOURCE_REFUSAL_CODES.has(String((error as { code?: unknown }).code))) return 'blocked';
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
