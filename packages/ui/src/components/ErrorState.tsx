import { CloudOff, ShieldAlert, TriangleAlert, WifiOff, type LucideIcon } from 'lucide-react';
import { useErrorKind, useRetryOnReconnect, type ErrorKind } from '../lib/connectivity';
import { EmptyState } from './EmptyState';

const COPY: Record<ErrorKind, { Icon: LucideIcon; title: string; text: string }> = {
  offline: { Icon: WifiOff, title: "You're offline", text: 'Check your connection and try again. Your library still works.' },
  timeout: { Icon: CloudOff, title: 'That took too long', text: 'The source did not answer in time. Try again.' },
  blocked: { Icon: ShieldAlert, title: 'Address blocked', text: 'That address points to a private network and is blocked.' },
  source: { Icon: TriangleAlert, title: 'The source had a problem', text: 'It may be down or may have changed. Try again later.' },
  unknown: { Icon: TriangleAlert, title: 'Something went wrong', text: 'Try again.' },
};

/**
 * A whole list or screen that failed to load: what happened in plain words (never the error's own text), and Retry.
 * It also retries once by itself when the connection comes back.
 */
export function ErrorState({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const kind = useErrorKind(error);
  useRetryOnReconnect(onRetry, true);
  const { Icon, title, text } = COPY[kind];
  return (
    <div role="alert">
      <EmptyState Icon={Icon} title={title} text={text}>
        <button type="button" className="btn btn--block" onClick={onRetry}>
          Retry
        </button>
      </EmptyState>
    </div>
  );
}
