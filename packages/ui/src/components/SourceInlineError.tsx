import { describeError } from '../screens/browse/errors';
import { describeSourceFailure } from '../screens/browse/source-failure';
import { InlineError } from './InlineError';
import { SourceQuote, SourceSettingsLink, useShowSourceSettings } from './SourceFailureDetails';

/**
 * A failed source call shown inline (series page, reader): the plain line, then what the extension said as a quote, or why the
 * app refused the request, with Retry and, where it helps, a way to the source's settings. Any other error reads as before.
 */
export function SourceInlineError({ error, sourceId, onRetry }: { error: unknown; sourceId?: number; onRetry?: () => void }) {
  const failure = describeSourceFailure(error);
  const settings = useShowSourceSettings(failure, sourceId);
  if (!failure) return <InlineError message={describeError(error)} {...(onRetry ? { onRetry } : {})} />;
  return (
    <div className="note note--err" role="alert">
      <span>{failure.kind === 'policy' ? failure.sentence : describeError(error)}</span>
      <SourceQuote failure={failure} />
      {settings && sourceId !== undefined ? <SourceSettingsLink sourceId={sourceId} className="btn btn--sm" /> : null}
      {onRetry ? (
        <button type="button" className="btn btn--sm" onClick={onRetry}>
          Retry
        </button>
      ) : null}
    </div>
  );
}
