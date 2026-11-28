import { Search } from 'lucide-react';
import { Link, NavLink, Outlet } from 'react-router';
import { browseRoutes } from '../../routes';

/** Browse: the Sources and Repositories sections, like Komikku's Browse tab (mocks 02 and 03). */
export function BrowseTabs() {
  return (
    <main className="screen">
      <div className="large-row">
        <h1 className="large-title">Browse</h1>
        <div className="large-row__actions">
          <Link to={browseRoutes.search} className="icon-btn" aria-label="Search all sources">
            <Search size={22} strokeWidth={1.5} aria-hidden="true" />
          </Link>
        </div>
      </div>
      <nav className="seg" aria-label="Browse sections">
        <NavLink to={browseRoutes.sources} end className={({ isActive }) => (isActive ? 'on' : undefined)}>
          Sources
        </NavLink>
        <NavLink to={browseRoutes.repositories} className={({ isActive }) => (isActive ? 'on' : undefined)}>
          Repositories
        </NavLink>
      </nav>
      <Outlet />
    </main>
  );
}
