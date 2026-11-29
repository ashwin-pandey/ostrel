import { formatBytes } from '../../lib/format';
import type { StorageUsage } from '../../offline/types';

const PARTS = [
  { key: 'downloads', label: 'Downloads' },
  { key: 'imageCache', label: 'Image cache' },
  { key: 'database', label: 'Database' },
] as const;

/** The stacked bar of mock 32: what Ostrel stores, split into downloads, image cache and database. */
export function UsageBar({ usage }: { usage: StorageUsage }) {
  const total = usage.downloads + usage.imageCache + usage.database;
  return (
    <div className="usage">
      <div className="usage__bar" role="img" aria-label={`Storage used by Ostrel: ${formatBytes(total)}`}>
        {PARTS.map((p) => (
          <span key={p.key} data-segment={p.key} className={`usage__seg usage__seg--${p.key}`} style={{ width: `${total === 0 ? 0 : (usage[p.key] / total) * 100}%` }} />
        ))}
      </div>
      <ul className="usage__legend">
        {PARTS.map((p) => (
          <li key={p.key}>
            <span className={`usage__dot usage__seg--${p.key}`} aria-hidden="true" />
            {`${p.label} ${formatBytes(usage[p.key])}`}
          </li>
        ))}
      </ul>
    </div>
  );
}
