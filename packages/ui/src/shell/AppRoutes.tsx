import { Navigate, Route, Routes } from 'react-router';
import { EmptyLibrary } from '../screens/library/EmptyLibrary';
import { TabScreen } from '../screens/placeholder/TabScreen';
import { AddRepository } from '../screens/browse/AddRepository';
import { BrowseTabs } from '../screens/browse/BrowseTabs';
import { Repositories } from '../screens/browse/Repositories';
import { RepoSources } from '../screens/browse/RepoSources';
import { SourcesList } from '../screens/browse/SourcesList';
import { browseRoutes, routes } from '../routes';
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
        <Route path={routes.browse} element={<BrowseTabs />}>
          <Route index element={<SourcesList />} />
          <Route path="repositories" element={<Repositories />} />
        </Route>
        <Route path={browseRoutes.add} element={<AddRepository />} />
        <Route path={`${browseRoutes.repositories}/:repoId`} element={<RepoSources />} />
        <Route path={routes.more} element={<TabScreen title="More" message="Settings will be here." />} />
        <Route path="*" element={<Navigate to={routes.library} replace />} />
      </Route>
    </Routes>
  );
}
