import { UninstallBlockedError, type SourceInfo } from '@ostrel/core';
import { useState } from 'react';
import { BusyButton } from '../../components/BusyButton';
import { InlineError } from '../../components/InlineError';
import { Sheet } from '../../components/Sheet';
import { describeError } from './errors';
import { useRemoveSourceSeries, useUninstallSource } from './queries';

/**
 * Removing an installed source. Core refuses while series of it are in the library, and so does this sheet: it says how many
 * must go first and offers one button that takes them all out of the library (their downloaded chapters and reading history
 * stay). Only then can the source be removed. The package and its files go; if it is installed again from its repository
 * that is a fresh install. A package can hold several sources; they all go together.
 */
export function RemoveSource({ source, siblings, onClose }: { source: SourceInfo; siblings: SourceInfo[]; onClose: () => void }) {
  const uninstall = useUninstallSource();
  const removeSeries = useRemoveSourceSeries();
  const [usedBy, setUsedBy] = useState<number | null>(null);
  const [removedSeries, setRemovedSeries] = useState<number | null>(null);
  const others = siblings.filter((s) => s.id !== source.id);
  const busy = uninstall.isPending || removeSeries.isPending;

  const tryRemove = () =>
    uninstall.mutate(source.pkgRowId, {
      onSuccess: onClose,
      onError: (e) => {
        if (e instanceof UninstallBlockedError) {
          setUsedBy(e.libraryRows);
          setRemovedSeries(null);
        }
      },
    });
  const clearLibrary = () =>
    removeSeries.mutate(source.pkgRowId, {
      onSuccess: (count) => {
        setRemovedSeries(count);
        setUsedBy(null);
      },
    });

  return (
    <Sheet title={`Remove ${source.name}?`} {...(busy ? {} : { onClose })}>
      <p className="help">
        {others.length > 0 ? `This removes the whole package, so all ${others.length + 1} sources in it go: ${[source, ...others].map((s) => s.name).join(', ')}. ` : 'This removes the source from your phone. '}
        Series in your library stay, with their downloaded chapters and your reading history, but they cannot load new chapters until you install the source again from its repository.
      </p>
      {removedSeries !== null ? (
        <div className="note" role="status">
          <span>{removedSeries} series were removed from your library. You can remove the source now.</span>
        </div>
      ) : null}
      {usedBy !== null ? (
        <>
          <div className="note note--err" role="alert">
            <span>
              {usedBy} series in your library come from this source. Remove them from your library first, then remove the source.
            </span>
          </div>
          {removeSeries.isError ? <InlineError message={describeError(removeSeries.error)} /> : null}
        </>
      ) : uninstall.isError ? (
        <InlineError message={describeError(uninstall.error)} />
      ) : null}
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        {usedBy !== null ? (
          <BusyButton pending={removeSeries.isPending} className="btn btn--danger" onClick={clearLibrary}>
            Remove the {usedBy} series from my library
          </BusyButton>
        ) : (
          <BusyButton pending={uninstall.isPending} className="btn btn--danger" onClick={tryRemove}>
            Remove
          </BusyButton>
        )}
      </div>
    </Sheet>
  );
}
