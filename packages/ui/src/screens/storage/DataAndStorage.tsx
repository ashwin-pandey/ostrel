import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { ScreenBar } from '../../components/ScreenBar';
import { Sheet } from '../../components/Sheet';
import { formatBytes } from '../../lib/format';
import { OFFLINE_DEFAULTS, useOffline, type OfflineSettings } from '../../offline/types';
import { describeError } from '../browse/errors';
import { moreRoutes } from '../../routes';
import { UsageBar } from './UsageBar';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const DOWNLOAD_CAPS = [1, 2, 5, 10, 20].map((n) => n * GB);
const IMAGE_CAPS = [100, 250, 500, 1000].map((n) => n * MB);

function useOfflineSetting<K extends keyof OfflineSettings>(key: K) {
  const core = useOffline();
  const client = useQueryClient();
  const query = useQuery({ queryKey: ['settings', key], queryFn: async () => ((await (core.settings.get as (k: string) => Promise<unknown>)(key)) ?? OFFLINE_DEFAULTS[key]) as OfflineSettings[K] });
  const set = (value: OfflineSettings[K]) => {
    client.setQueryData(['settings', key], value);
    void (core.settings.set as (k: string, v: unknown) => Promise<void>)(key, value).catch(() => client.invalidateQueries({ queryKey: ['settings', key] }));
  };
  return { value: query.data, set };
}

function CapPicker({ label, id, value, choices, onChange }: { label: string; id: string; value: number | undefined; choices: number[]; onChange: (bytes: number) => void }) {
  const current = value ?? choices[Math.floor(choices.length / 2)]!;
  // A stored value that is not on the list (set by an older build) stays visible instead of being replaced.
  const options = choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
  return (
    <li className="row">
      <label className="grow t" htmlFor={id}>
        {label}
      </label>
      <select id={id} className="field field--select" value={String(current)} onChange={(e) => onChange(Number(e.target.value))}>
        {options.map((b) => (
          <option key={b} value={String(b)}>
            {formatBytes(b)}
          </option>
        ))}
      </select>
    </li>
  );
}

type Confirm = { title: string; text: string; action: 'Clear' | 'Delete'; run: () => Promise<void>; danger: boolean };

/** Data and storage (mock 32): what is stored, the caps, and the two clean-up actions behind a confirmation. */
export function DataAndStorage() {
  const core = useOffline();
  const client = useQueryClient();
  const usage = useQuery({ queryKey: ['storage', 'usage'], queryFn: () => core.storage.usage() });
  const downloadCap = useOfflineSetting('downloadCapBytes');
  const imageCap = useOfflineSetting('imageCacheCapBytes');
  const deleteRead = useOfflineSetting('deleteReadDownloads');
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const run = useMutation({
    mutationFn: async (c: Confirm) => c.run(),
    onSuccess: async () => {
      setConfirm(null);
      await client.invalidateQueries({ queryKey: ['storage', 'usage'] });
    },
  });
  const open = (c: Confirm) => {
    run.reset();
    setConfirm(c);
  };

  const u = usage.data;
  const total = u ? u.downloads + u.imageCache + u.database : 0;
  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => usage.refetch()}>
        <ScreenBar title="Data and storage" back={{ to: moreRoutes.root, label: 'More' }} />
        {usage.isError ? <InlineError message={describeError(usage.error)} onRetry={() => void usage.refetch()} /> : null}
        {u ? (
          <section className="usage-card" aria-label="Storage used">
            <div className="usage-card__head">
              <h2 className="usage-card__total">{`${formatBytes(total)} used`}</h2>
              <span className="s">{`${formatBytes(u.free)} free`}</span>
            </div>
            <UsageBar usage={u} />
          </section>
        ) : null}

        <ul className="list">
          <CapPicker label="Download cap" id="download-cap" value={downloadCap.value} choices={DOWNLOAD_CAPS} onChange={downloadCap.set} />
          <CapPicker label="Image cache cap" id="image-cap" value={imageCap.value} choices={IMAGE_CAPS} onChange={imageCap.set} />
          <li className="row">
            <span className="grow">
              <label className="t" htmlFor="delete-read">
                Delete read chapters
              </label>
              <span className="s">After finishing a series</span>
            </span>
            <input id="delete-read" type="checkbox" role="switch" className="switch" checked={deleteRead.value ?? false} onChange={(e) => deleteRead.set(e.target.checked)} aria-label="Delete read chapters" />
          </li>
        </ul>

        <div className="btns btns--stack">
          <button
            type="button"
            className="btn"
            onClick={() => open({ title: 'Clear the image cache?', text: 'Covers of your library are kept. Downloaded chapters stay and still read offline. Other images load again when needed.', action: 'Clear', run: () => core.storage.clearImageCache(), danger: false })}
          >
            Clear image cache
          </button>
          <button
            type="button"
            className="btn btn--danger"
            onClick={() => open({ title: 'Delete all downloads?', text: 'The saved chapter pages are removed from this device. Your library and reading history are kept, and you can download again.', action: 'Delete', run: () => core.storage.deleteAllDownloads(), danger: true })}
          >
            Delete all downloads
          </button>
        </div>

        {confirm ? (
          <Sheet title={confirm.title} {...(run.isPending ? {} : { onClose: () => setConfirm(null) })}>
            <p className="help">{confirm.text}</p>
            {run.isError ? <InlineError message={describeError(run.error)} /> : null}
            <div className="btns">
              <button type="button" className="btn" disabled={run.isPending} onClick={() => setConfirm(null)}>
                Cancel
              </button>
              <button type="button" className={`btn ${confirm.danger ? 'btn--danger' : 'btn--primary'}`} disabled={run.isPending} onClick={() => run.mutate(confirm)}>
                {run.isPending ? 'Working…' : confirm.action}
              </button>
            </div>
          </Sheet>
        ) : null}
      </PullToRefresh>
    </main>
  );
}
