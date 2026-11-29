import { Link } from 'react-router';
import { browseRoutes } from '../routes';
import { useSourcePreferences } from '../screens/browse/queries';
import type { SourceFailure } from '../screens/browse/source-failure';

/** The "Open source settings" link and the quote that go with a source failure. */
export function useShowSourceSettings(failure: SourceFailure | null, sourceId: number | undefined): boolean {
  // Only asked when it can change the answer: the message does not already speak of settings, and there is a source.
  const needsLookup = sourceId !== undefined && failure?.kind === 'extension' && !failure.mentionsSettings;
  const prefs = useSourcePreferences(sourceId ?? 0, needsLookup);
  if (sourceId === undefined || !failure) return false;
  if (failure.kind === 'policy') return failure.settingsHelps;
  return failure.mentionsSettings || (prefs.data?.defs.length ?? 0) > 0;
}

export function SourceQuote({ failure }: { failure: SourceFailure | null }) {
  return failure?.kind === 'extension' ? <blockquote className="error-quote">{failure.quote}</blockquote> : null;
}

export function SourceSettingsLink({ sourceId, className = 'btn btn--block' }: { sourceId: number; className?: string }) {
  return (
    <Link to={browseRoutes.sourceSettings(sourceId)} className={className}>
      Open source settings
    </Link>
  );
}
