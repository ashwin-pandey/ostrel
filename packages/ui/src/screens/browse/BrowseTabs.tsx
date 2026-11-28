import { NavLink, Outlet } from 'react-router';
import { browseRoutes } from '../../routes';

/** Browse: the Sources and Repositories sections, like Komikku's Browse tab (mocks 02 and 03). */
export function BrowseTabs() {
  return (
    <main className="screen">
      <h1 className="large-title">Browse</h1>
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
