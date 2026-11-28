import { ChevronRight, UserRoundCog } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { ScreenBar } from '../../components/ScreenBar';
import { moreRoutes } from '../../routes';
import { useInstallStatus, useOwnerToggle } from './queries';

/** Settings > Advanced. The owner toggle exists only on sideloaded builds and is off by default (amendments L2). */
export function Advanced() {
  const status = useInstallStatus();
  const owner = useOwnerToggle();
  const titleId = useId();
  const sideloaded = status.data != null;
  return (
    <main className="screen">
      <ScreenBar title="Advanced" back={{ to: moreRoutes.root, label: 'More' }} />
      {status.isPending ? null : !sideloaded ? (
        <p className="screen__hint">No advanced options on this install.</p>
      ) : (
        <ul className="list">
          <li className="row">
            <UserRoundCog size={22} strokeWidth={1.5} aria-hidden="true" />
            <span className="grow">
              <span className="t" id={titleId}>
                Owner options
              </span>
              <span className="s">Show install details on this phone</span>
            </span>
            <input type="checkbox" className="switch" aria-labelledby={titleId} checked={owner.value === true} disabled={!owner.loaded} onChange={(e) => owner.set(e.target.checked)} />
          </li>
          {owner.value === true ? (
            <li>
              <Link to={moreRoutes.installStatus} className="row">
                <span className="grow">
                  <span className="t">Install status</span>
                  <span className="s">When this build expires</span>
                </span>
                <ChevronRight size={20} strokeWidth={1.5} aria-hidden="true" />
              </Link>
            </li>
          ) : null}
        </ul>
      )}
    </main>
  );
}
