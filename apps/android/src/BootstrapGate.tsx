import { ErrorScreen, Loader, type BuildInfo } from '@ostrel/ui';
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { getDbPrepareStatus, subscribeDbPrepare } from './adapters/db-open';
import { buildDiagnostics } from './bootstrap';
import { UnreadableDatabase } from './UnreadableDatabase';

type State<T> = { status: 'loading' } | { status: 'ready'; value: T } | { status: 'failed'; error: unknown };

/**
 * Starts the app (`start` is `bootstrap()` on device) and shows what a person needs while it does: a short loading
 * state, then the app, or an error screen with Retry and a Copy diagnostics action when the database cannot open.
 */
export function BootstrapGate<T>({ start, startFresh, quit, appVersion, osVersion, buildInfo, children }: { start: () => Promise<T>; /** Deletes the library and its key (after the person confirmed), so the next start makes an empty one. */ startFresh?: () => Promise<void>; quit?: () => void; appVersion: string; osVersion: string; buildInfo?: BuildInfo; children: (value: T) => ReactNode }) {
  const [state, setState] = useState<State<T>>({ status: 'loading' });
  const [copied, setCopied] = useState(false);
  const securing = useSyncExternalStore(subscribeDbPrepare, () => getDbPrepareStatus().securing);

  const run = useCallback(() => {
    setState({ status: 'loading' });
    setCopied(false);
    start().then(
      (value) => setState({ status: 'ready', value }),
      (error: unknown) => setState({ status: 'failed', error }),
    );
  }, [start]);

  useEffect(run, [run]);

  if (state.status === 'ready') return <>{children(state.value)}</>;
  if (state.status === 'loading') {
    return (
      <main className="error-screen" aria-busy="true">
        <Loader label={securing ? 'Securing your library' : 'Starting Ostrel'} />
        <p>{securing ? 'Securing your library…' : 'Starting Ostrel…'}</p>
        {securing ? <p className="help">This happens once after an update and can take a moment. Please keep the app open.</p> : null}
      </main>
    );
  }
  if (startFresh && state.error instanceof Error && state.error.name === 'DatabaseUnreadableError') {
    return (
      <UnreadableDatabase
        onStartFresh={async () => {
          await startFresh();
          run();
        }}
        {...(quit ? { onQuit: quit } : {})}
      />
    );
  }
  const diagnostics = buildDiagnostics({ appVersion, osVersion, error: state.error, ...(buildInfo ? { buildInfo } : {}) });
  return (
    <>
      <ErrorScreen title="Ostrel could not start" detail="Your library is safe. Try again, and if it keeps happening copy the diagnostics for a report." onRetry={run} />
      <div className="error-screen__extra" style={{ textAlign: 'center', paddingBottom: 24 }}>
        <button
          type="button"
          className="btn"
          onClick={() => {
            void navigator.clipboard.writeText(diagnostics).then(() => setCopied(true));
          }}
        >
          Copy diagnostics
        </button>
        {copied ? <p role="status">Copied</p> : null}
      </div>
    </>
  );
}
