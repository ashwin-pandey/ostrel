import { useEffect, useState } from 'react';
import { Loader } from '../brand/Loader';
import { useCore } from '../shell/CoreProvider';

/** True while `sourceId` is waiting for a site verification (a solve): it is told at once, and it is asked once on opening. */
export function useVerifying(sourceId: number | undefined): boolean {
  const core = useCore();
  const [verifying, setVerifying] = useState(false);
  useEffect(() => {
    if (sourceId === undefined || !Number.isFinite(sourceId)) return;
    let live = true;
    let off: () => void = () => undefined;
    try {
      off = core.sources.subscribeCallState((e) => {
        if (live && e.sourceId === sourceId) setVerifying(e.state === 'verifying');
      });
      void core.sources
        .verifyingSources()
        .then((ids) => {
          if (live && ids.includes(sourceId)) setVerifying(true);
        })
        .catch(() => undefined);
    } catch {
      // A core without the call-state feed: the line never shows.
    }
    return () => {
      live = false;
      setVerifying(false);
      off();
    };
  }, [core, sourceId]);
  return verifying;
}

/** The line shown while a source verifies the site: the brand loader and plain words (the loader is the status, the words are text). */
export function VerifyingNote() {
  return (
    <div className="verifying" role="status">
      <Loader size={20} decorative />
      <span>Verifying the site</span>
    </div>
  );
}
