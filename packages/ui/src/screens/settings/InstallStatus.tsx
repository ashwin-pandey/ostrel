import { BusyButton } from '../../components/BusyButton';
import { Navigate } from 'react-router';
import { Share2, TriangleAlert } from 'lucide-react';
import { ScreenBar } from '../../components/ScreenBar';
import { moreRoutes } from '../../routes';
import { formatRemaining } from './format-remaining';
import { useCreateBackup, useInstallStatus, useOwnerToggle } from './queries';

const WHEN = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' } as const;
const when = (ms: number | null) => (ms === null ? '—' : new Date(ms).toLocaleString('en-GB', WHEN));
const METHOD = { profile: 'Read from the install profile', stored: 'Estimated from the install date', unknown: 'Unknown' } as const;

/**
 * Install status (mock 35). Hidden by default: it exists only on sideloaded builds and only after the owner turns
 * it on in Settings > Advanced. It shows dates, the countdown and the refresh method, and nothing else: never the
 * Apple Account, team id or bundle id.
 */
export function InstallStatus() {
  const status = useInstallStatus();
  const owner = useOwnerToggle();
  const backup = useCreateBackup();

  if (status.isPending || (!owner.loaded && owner.value === undefined && !status.isError)) {
    if (!status.isPending && owner.value === undefined) return <Navigate to={moreRoutes.advanced} replace />;
    return null;
  }
  const info = status.data;
  if (!info || owner.value !== true) return <Navigate to={moreRoutes.advanced} replace />;

  const expired = info.remainingMs !== null && info.remainingMs <= 0;
  const near = info.level === 'soon' || info.level === 'critical';
  return (
    <main className="screen">
      <ScreenBar title="Install status" back={{ to: moreRoutes.advanced, label: 'Advanced' }} />
      <div className="ring-big">
        {info.remainingMs === null ? (
          <b>Expiry unknown</b>
        ) : (
          <>
            <b>{expired ? 'Expired' : formatRemaining(info.remainingMs)}</b>
            <small>until this build expires</small>
          </>
        )}
      </div>
      {near ? (
        <div className="note note--warn">
          <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>Refresh the install before the countdown ends, or the app will stop opening.</span>
        </div>
      ) : null}
      <ul className="list">
        <li className="kv">
          <span>Installed</span>
          <span>{when(info.installedAt)}</span>
        </li>
        <li className="kv">
          <span>Expires</span>
          <span>{when(info.expiresAt)}</span>
        </li>
        <li className="kv">
          <span>Refresh method</span>
          <span>{METHOD[info.method]}</span>
        </li>
        <li className="row">
          <span className="grow">
            <span className="t">Reminder 24 h before expiry</span>
            <span className="s">Always on. It is also shown to everyone as a banner.</span>
          </span>
        </li>
      </ul>
      <p className="help">The app cannot tell if its data was lost when it is re-installed under a different identity. Back up regularly.</p>
      {backup.isSuccess ? (
        <div className="note note--info" role="status">
          <span>Backup created. Choose where to keep it.</span>
        </div>
      ) : null}
      {backup.isError ? (
        <div className="note note--err" role="alert">
          <span>The backup could not be created. Try again.</span>
        </div>
      ) : null}
      <div className="btns btns--stack">
        <BusyButton pending={backup.isPending} className="btn btn--primary" onClick={() => backup.mutate()}>
          <Share2 size={18} strokeWidth={1.5} aria-hidden="true" />
          Back up library now
        </BusyButton>
      </div>
    </main>
  );
}
