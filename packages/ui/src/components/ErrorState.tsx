import { CloudOff, ShieldAlert, TriangleAlert, WifiOff, type LucideIcon } from 'lucide-react';
import { useErrorKind, useRetryOnReconnect, type ErrorKind } from '../lib/connectivity';
import { describeSourceFailure } from '../screens/browse/source-failure';
import { EmptyState } from './EmptyState';
import { SourceQuote, SourceSettingsLink, useShowSourceSettings } from './SourceFailureDetails';

const COPY: Record<ErrorKind, { Icon: LucideIcon; title: string; text: string }> = {
  offline: { Icon: WifiOff, title: "You're offline", text: 'Check your connection and try again. Your library still works.' },
  timeout: { Icon: CloudOff, title: 'That took too long', text: 'The source did not answer in time. Try again.' },
  blocked: { Icon: ShieldAlert, title: 'Address blocked', text: 'That address points to a private network and is blocked.' },
  source: { Icon: TriangleAlert, title: 'The source had a problem', text: 'It may be down or may have changed. Try again later.' },
  unknown: { Icon: TriangleAlert, title: 'Something went wrong', text: 'Try again.' },
};

/**
 * A whole list or screen that failed to load: what happened in plain words, and Retry. The error's own text is never shown,
 * except the cleaned single line an Android or JS source wrote itself (see `describeSourceFailure`), as a quote under the title.
 * It also retries once by itself when the connection comes back.
 */
export function ErrorState({ error, sourceId, onRetry }: { error: unknown; /** The source that failed, to offer its settings. */ sourceId?: number; onRetry: () => void }) {
  const kind = useErrorKind(error);
  useRetryOnReconnect(onRetry, true);
  const { Icon, title: kindTitle, text } = COPY[kind];
  // What the extension said (or why the app refused its request) only matters while the phone is online.
  const failure = kind === 'offline' ? null : describeSourceFailure(error);
  const settings = useShowSourceSettings(failure, sourceId);
  const title = failure?.kind === 'policy' && failure.title ? failure.title : kindTitle;
  return (
    <div role="alert">
      <EmptyState Icon={Icon} title={title} text={failure?.kind === 'policy' ? failure.sentence : text}>
        <SourceQuote failure={failure} />
        {settings && sourceId !== undefined ? <SourceSettingsLink sourceId={sourceId} /> : null}
        <button type="button" className="btn btn--block" onClick={onRetry}>
          Retry
        </button>
      </EmptyState>
    </div>
  );
}
