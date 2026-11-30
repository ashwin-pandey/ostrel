import { Navigate, Route, Routes } from 'react-router';
import { AddRepository } from '../screens/browse/AddRepository';
import { GlobalSearch } from '../screens/browse/GlobalSearch';
import { SourceCatalogue } from '../screens/browse/SourceCatalogue';
import { SourceSettings } from '../screens/browse/SourceSettings';
import { Categories } from '../screens/library/Categories';
import { DownloadQueue } from '../screens/downloads/DownloadQueue';
import { DataAndStorage } from '../screens/storage/DataAndStorage';
import { Updates } from '../screens/updates/Updates';
import { MangaDetail } from '../screens/detail/MangaDetail';
import { History } from '../screens/history/History';
import { Library } from '../screens/library/Library';
import { ReaderRoute } from '../screens/reader/Reader';
import { BrowseTabs } from '../screens/browse/BrowseTabs';
import { Repositories } from '../screens/browse/Repositories';
import { RepoSources } from '../screens/browse/RepoSources';
import { SourcesList } from '../screens/browse/SourcesList';
import { About } from '../screens/settings/About';
import { Advanced } from '../screens/settings/Advanced';
import { ExtensionRuntime } from '../screens/settings/ExtensionRuntime';
import { Backup } from '../screens/settings/Backup';
import { InstallStatus } from '../screens/settings/InstallStatus';
import { More } from '../screens/settings/More';
import { browseRoutes, moreRoutes, routes } from '../routes';
import { AppShell } from './AppShell';

/** The route table. The host app wraps this in a router (hash router on device, memory router in tests). */
export function AppRoutes() {
  return (
    <Routes>
      {/* The reader is full screen: it lives outside the tab shell. */}
      <Route path="/manga/:mangaId/read/:chapterId" element={<ReaderRoute />} />
      <Route element={<AppShell />}>
        <Route path="/" element={<Navigate to={routes.library} replace />} />
        <Route path={routes.library} element={<Library />} />
        <Route path={routes.updates} element={<Updates />} />
        <Route path={routes.history} element={<History />} />
        <Route path="/manga/:mangaId" element={<MangaDetail />} />
        <Route path={routes.browse} element={<BrowseTabs />}>
          <Route index element={<SourcesList />} />
          <Route path="repositories" element={<Repositories />} />
        </Route>
        <Route path={browseRoutes.add} element={<AddRepository />} />
        <Route path={browseRoutes.search} element={<GlobalSearch />} />
        <Route path="/browse/source/:sourceId" element={<SourceCatalogue />} />
        <Route path="/browse/source/:sourceId/settings" element={<SourceSettings />} />
        <Route path={`${browseRoutes.repositories}/:repoId`} element={<RepoSources />} />
        <Route path={routes.more} element={<More />} />
        <Route path={moreRoutes.backup} element={<Backup />} />
        <Route path={moreRoutes.about} element={<About />} />
        <Route path={moreRoutes.categories} element={<Categories />} />
        <Route path={moreRoutes.downloads} element={<DownloadQueue />} />
        <Route path={moreRoutes.storage} element={<DataAndStorage />} />
        <Route path={moreRoutes.advanced} element={<Advanced />} />
        <Route path={moreRoutes.extensionRuntime} element={<ExtensionRuntime />} />
        <Route path={moreRoutes.installStatus} element={<InstallStatus />} />
        <Route path="*" element={<Navigate to={routes.library} replace />} />
      </Route>
    </Routes>
  );
}
