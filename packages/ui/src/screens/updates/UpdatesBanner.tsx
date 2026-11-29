import type { UpdateStatus } from '../../offline/types';

/** "Updating library 9 of 24" with a progress bar, while the library refreshes (mock 23). */
export function UpdatesBanner({ status }: { status: UpdateStatus }) {
  if (!status.running) return null;
  return (
    <div className="note note--info updates-banner" role="status">
      <span>{`Updating library ${status.done} of ${status.total}`}</span>
      <div className="progress" role="progressbar" aria-label="Library update" aria-valuemin={0} aria-valuemax={status.total} aria-valuenow={status.done}>
        <span className="progress__fill" style={{ width: `${status.total === 0 ? 0 : Math.min(100, (status.done / status.total) * 100)}%` }} />
      </div>
    </div>
  );
}
