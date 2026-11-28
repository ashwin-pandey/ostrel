import { Navigate, Route, Routes } from 'react-router';
import { EmptyLibrary } from '../screens/library/EmptyLibrary';
import { TabScreen } from '../screens/placeholder/TabScreen';
import { routes } from '../routes';
import { AppShell } from './AppShell';

/** The route table. The host app wraps this in a router (hash router on device, memory router in tests). */
export function AppRoutes() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Navigate to={routes.library} replace />} />
        <Route path={routes.library} element={<EmptyLibrary />} />
        <Route path={routes.updates} element={<TabScreen title="Updates" message="New chapters will show up here." />} />
        <Route path={routes.history} element={<TabScreen title="History" message="Chapters you read will show up here." />} />
        <Route path={routes.browse} element={<TabScreen title="Browse" message="Sources and repositories will be managed here." />} />
        <Route path={routes.more} element={<TabScreen title="More" message="Settings will be here." />} />
        <Route path="*" element={<Navigate to={routes.library} replace />} />
      </Route>
    </Routes>
  );
}
