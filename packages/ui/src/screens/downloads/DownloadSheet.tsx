import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { Chapter } from '@ostrel/core';
import { InlineError } from '../../components/InlineError';
import { Sheet } from '../../components/Sheet';
import { formatBytes } from '../../lib/format';
import { useOffline } from '../../offline/types';
import { describeError } from '../browse/errors';
import { downloadChoices } from './download-plan';

/**
 * Download options (mock 26), opened from the series page: the next chapter, the next 5 or 10, all unread, or all. A choice
 * queues exactly the chapters it names (never one that is downloaded or already waiting) and closes the sheet.
 */
export function DownloadSheet({ mangaTitle, chapters, inQueue, onClose }: { mangaTitle: string; chapters: Chapter[]; inQueue: ReadonlySet<number>; onClose: () => void }) {
  const core = useOffline();
  const choices = downloadChoices(chapters, inQueue);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const unread = chapters.filter((c) => !c.read).length;

  // "about N MB" comes from what earlier downloads weighed; with no history core answers null and nothing is shown.
  const estimates = useQuery({
    queryKey: ['downloads', 'estimate', choices.map((c) => `${c.key}:${c.ids.join(',')}`).join('|')],
    queryFn: async () => Object.fromEntries(await Promise.all(choices.map(async (c) => [c.key, (await core.downloads.estimate(c.ids)).bytes] as const))),
    enabled: choices.length > 0,
    staleTime: 0,
    gcTime: 0,
  });

  const start = async (ids: number[]) => {
    setBusy(true);
    setError(null);
    try {
      await core.downloads.enqueue(ids);
      onClose();
    } catch (e) {
      setError(describeError(e));
      setBusy(false);
    }
  };

  return (
    <Sheet title="Download" subtitle={`${mangaTitle} · ${unread} unread`} {...(busy ? {} : { onClose })}>
      {choices.length === 0 ? (
        <p className="help">Everything is already downloaded or queued.</p>
      ) : (
        <ul className="list">
          {choices.map((c) => {
            const bytes = estimates.data?.[c.key];
            return (
              <li key={c.key}>
                <button type="button" className="row row--button" disabled={busy} onClick={() => void start(c.ids)}>
                  <span className="grow">
                    <span className="t">{c.label}</span>
                    <span className="s">{`${c.ids.length} chapter${c.ids.length === 1 ? '' : 's'}${typeof bytes === 'number' ? ` · about ${formatBytes(bytes)}` : ''}`}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error ? <InlineError message={error} /> : null}
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </Sheet>
  );
}
