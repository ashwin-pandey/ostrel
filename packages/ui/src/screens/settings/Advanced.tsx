import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Coffee, UserRoundCog } from 'lucide-react';
import { useId } from 'react';
import { Link } from 'react-router';
import { ScreenBar } from '../../components/ScreenBar';
import { usePlatform } from '../../platform/Platform';
import { moreRoutes } from '../../routes';
import { useInstallStatus, useOwnerToggle } from './queries';

/** Settings > Advanced. The owner toggle exists only on sideloaded builds and is off by default (amendments L2). */
export function Advanced() {
  const status = useInstallStatus();
  const owner = useOwnerToggle();
  const titleId = useId();
  const platform = usePlatform();
  const runtime = useQuery({ queryKey: ['platform', 'runtimeInfo'], queryFn: () => platform.runtimeInfo().catch(() => null) });
  const hasRuntime = runtime.data?.embedded === true;
  const sideloaded = status.data != null;
  return (
    <main className="screen">
      <ScreenBar title="Advanced" back={{ to: moreRoutes.root, label: 'More' }} />
      {status.isPending || runtime.isPending ? null : !sideloaded && !hasRuntime ? (
        <p className="screen__hint">No advanced options on this install.</p>
      ) : (
        <ul className="list">
          {hasRuntime ? (
            <li>
              <Link to={moreRoutes.extensionRuntime} className="row">
                <Coffee size={22} strokeWidth={1.5} aria-hidden="true" />
                <span className="grow">
                  <span className="t">Android extensions</span>
                  <span className="s">Java runtime, memory limit and the sites extensions reach</span>
                </span>
                <ChevronRight size={20} strokeWidth={1.5} aria-hidden="true" />
              </Link>
            </li>
          ) : null}
          {sideloaded ? (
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
          ) : null}
          {sideloaded && owner.value === true ? (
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
