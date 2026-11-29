import { ChevronRight, Compass, Download, FolderOpen, HardDrive, Info, RotateCcw, Wrench, type LucideIcon } from 'lucide-react';
import { Link } from 'react-router';
import { Logo } from '../../brand/Logo';
import { usePlatform } from '../../platform/Platform';
import { browseRoutes, moreRoutes } from '../../routes';
import { useHideNsfw } from '../browse/queries';

const ROWS: { to: string; label: string; detail: string; Icon: LucideIcon }[] = [
  { to: browseRoutes.sources, label: 'Sources', detail: 'Installed sources and repositories', Icon: Compass },
  { to: moreRoutes.categories, label: 'Categories', detail: 'Group your library', Icon: FolderOpen },
  { to: moreRoutes.downloads, label: 'Downloads', detail: 'Chapters saved for offline reading', Icon: Download },
  { to: moreRoutes.storage, label: 'Data and storage', detail: 'What Ostrel stores, and the caps', Icon: HardDrive },
  { to: moreRoutes.backup, label: 'Backup and restore', detail: 'Save or restore your library', Icon: RotateCcw },
  { to: moreRoutes.advanced, label: 'Advanced', detail: '', Icon: Wrench },
  { to: moreRoutes.about, label: 'About and legal', detail: '', Icon: Info },
];

/** The More tab (mock 27), minimal for Phase 2: nothing here is an orphan and there is no signing entry. */
export function More() {
  const { appVersion, buildInfo } = usePlatform();
  const hideNsfw = useHideNsfw();
  return (
    <main className="screen">
      <div className="app-head">
        <Logo size={44} />
        <div>
          <h1 className="app-head__name">Ostrel</h1>
          <div className="app-head__sub">Version {appVersion} ({buildInfo.build}) · all data stays on this device</div>
        </div>
      </div>
      <ul className="list">
        <li className="row">
          <span className="grow">
            <label className="t" htmlFor="hide-nsfw">
              Hide NSFW content
            </label>
            <span className="s">Hides sources and series marked mixed or adult</span>
          </span>
          <input id="hide-nsfw" type="checkbox" className="switch" checked={hideNsfw.value ?? true} disabled={!hideNsfw.ready} onChange={(e) => hideNsfw.set(e.target.checked)} />
        </li>
      </ul>
      <ul className="list">
        {ROWS.map(({ to, label, detail, Icon }) => (
          <li key={to}>
            <Link to={to} className="row">
              <Icon size={22} strokeWidth={1.5} aria-hidden="true" />
              <span className="grow">
                <span className="t">{label}</span>
                {detail ? <span className="s">{detail}</span> : null}
              </span>
              <ChevronRight size={20} strokeWidth={1.5} aria-hidden="true" />
            </Link>
          </li>
        ))}
      </ul>
    </main>
  );
}
