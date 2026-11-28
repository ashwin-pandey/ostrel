import { Bell, BookOpen, Compass, Ellipsis, History, type LucideIcon } from 'lucide-react';
import { NavLink } from 'react-router';
import { routes, type RouteKey } from '../routes';

const TABS: { key: RouteKey; label: string; Icon: LucideIcon }[] = [
  { key: 'library', label: 'Library', Icon: BookOpen },
  { key: 'updates', label: 'Updates', Icon: Bell },
  { key: 'history', label: 'History', Icon: History },
  { key: 'browse', label: 'Browse', Icon: Compass },
  { key: 'more', label: 'More', Icon: Ellipsis },
];

/** The floating pill tab bar (mock 01). */
export function TabBar() {
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map(({ key, label, Icon }) => (
        <NavLink key={key} to={routes[key]} className={({ isActive }) => `tab${isActive ? ' tab--on' : ''}`}>
          <Icon size={22} strokeWidth={1.5} aria-hidden="true" />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
