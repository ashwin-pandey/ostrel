import { Loading } from '../../components/Loading';
import { Check, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { LanguageFilter } from './LanguageFilter';
import { useAutoDismiss } from '../../lib/auto-dismiss';
import { usePlatform } from '../../platform/Platform';
import { defaultLanguages, matchesLanguages, readRepoLanguages, writeRepoLanguages } from '../../lib/language-filter';
import type { AvailablePackage } from '@ostrel/core';
import { Link, useNavigate, useParams } from 'react-router';
import { Chip, ContentTypeChip, ContentWarningChip } from '../../components/Chip';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { SearchField } from '../../components/SearchField';
import { ScreenBar } from '../../components/ScreenBar';
import { Loader } from '../../brand/Loader';
import { languageTag } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { InstallSheet } from './InstallSheet';
import { KeyChanged } from './KeyChanged';
import { RemoveRepository } from './RemoveRepository';
import { useApplyUpdate, useAvailable, useHideNsfw, useInstall, useInstallPlan, usePkgRows, useRefreshRepos, useRemoveRepo, useRepos, useUpdatePlan } from './queries';
import { SourceRow } from './SourceRow';
import { UpdateApproval } from './UpdateApproval';

const langsOf = (pkg: AvailablePackage): string[] => [...new Set(pkg.sources.map((s) => s.lang))];

/**
 * One repository's packages (mock 06). Nothing is preselected and nothing installs without the install
 * sheet. A repository whose key changed shows the key-changed screen instead and loads no packages.
 */
export function RepoSources() {
  const params = useParams();
  const repoId = Number(params.repoId);
  const navigate = useNavigate();
  const repos = useRepos();
  const repo = repos.data?.find((r) => r.id === repoId);
  const keyChanged = repo?.keyChanged ?? false;
  const available = useAvailable(repoId, repo !== undefined && !keyChanged);
  const pkgRows = usePkgRows();
  const hideNsfw = useHideNsfw();
  const removeRepo = useRemoveRepo();
  const refresh = useRefreshRepos();
  useAutoDismiss(refresh.isSuccess, refresh.reset); // "Catalog refreshed." does not stay on screen

  const [query, setQuery] = useState('');
  const platform = usePlatform();
  // The chosen languages ([] shows everything), remembered per repository; until one is chosen the phone's languages are used.
  const [chosen, setChosen] = useState<{ repoId: number; languages: string[] } | null>(null);
  const [installTarget, setInstallTarget] = useState<string | null>(null);
  const [updateTarget, setUpdateTarget] = useState<number | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  const installPlan = useInstallPlan(repoId, installTarget);
  const install = useInstall();
  const updatePlan = useUpdatePlan(updateTarget);
  const applyUpdate = useApplyUpdate();

  if (repos.isError) return <InlineError message={describeError(repos.error)} onRetry={() => void repos.refetch()} />;
  if (!repos.data) return <Loading label="Loading repository" />;
  if (!repo) {
    return (
      <main className="screen">
        <ScreenBar title="Repository" back={{ to: browseRoutes.repositories, label: 'Back' }} />
        <p className="screen__hint">This repository no longer exists.</p>
      </main>
    );
  }
  if (repo.keyChanged) {
    return (
      <main className="screen">
        <ScreenBar title={repo.name} back={{ to: browseRoutes.repositories, label: 'Back' }} />
        <KeyChanged
          repo={repo}
          removing={removeRepo.isPending}
          onKeep={() => navigate(browseRoutes.repositories)}
          onRemove={() => removeRepo.mutate(repo.id, { onSuccess: () => navigate(browseRoutes.repositories) })}
        />
      </main>
    );
  }

  const all = available.data ?? [];
  const counts = new Map<string, number>();
  for (const pkg of all) for (const l of langsOf(pkg)) counts.set(l, (counts.get(l) ?? 0) + 1);
  const offered = [...counts.keys()];
  const languages = chosen?.repoId === repoId ? chosen.languages : (readRepoLanguages(repoId) ?? defaultLanguages(offered, platform.preferredLanguages));
  const chooseLanguages = (next: string[]) => {
    setChosen({ repoId, languages: next });
    writeRepoLanguages(repoId, next);
  };
  const q = query.trim().toLowerCase();
  const hide = hideNsfw.value === true;
  const shown = all.filter(
    (pkg) =>
      (!hide || pkg.contentWarning === 'safe') &&
      matchesLanguages(languages, langsOf(pkg)) &&
      (q === '' || pkg.name.toLowerCase().includes(q) || pkg.domains.some((d) => d.toLowerCase().includes(q))),
  );

  const review = (pkg: AvailablePackage) => {
    const row = pkgRows.data?.find((r) => r.pkgId === pkg.pkgId && r.repoId === repo.id);
    if (!row) {
      setUpdateError('This source is not installed from this repository.');
      return;
    }
    setUpdateError(null);
    setUpdateTarget(row.id);
  };

  const closeInstall = () => {
    install.reset();
    setInstallTarget(null);
  };
  const closeUpdate = () => {
    applyUpdate.reset();
    setUpdateTarget(null);
  };

  return (
    <main className="screen">
      <PullToRefresh onRefresh={() => refresh.mutateAsync([repo.id])}>
      <ScreenBar
        title={repo.name}
        back={{ to: browseRoutes.repositories, label: 'Back' }}
        actions={
          <button type="button" className="icon-btn" aria-label="Refresh repository" disabled={refresh.isPending} onClick={() => refresh.mutate([repo.id])}>
            {refresh.isPending ? <Loader size={20} label="Refreshing" /> : <RefreshCw size={20} strokeWidth={1.5} aria-hidden="true" />}
          </button>
        }
      />
      {refresh.isPending ? (
        <div className="note note--info" role="status">
          <Loader size={20} decorative />
          <span>Refreshing…</span>
        </div>
      ) : refresh.isSuccess ? (
        <div className="note note--info" role="status">
          <span>Catalog refreshed.</span>
        </div>
      ) : null}
      {refresh.isError ? <InlineError message={describeError(refresh.error)} onDismiss={refresh.reset} /> : null}
      <SearchField label="Search sources" value={query} onChange={setQuery} />
      <div className="chips chips--filters">
        <LanguageFilter counts={counts} selected={languages} onChange={chooseLanguages} />
        <button type="button" className="chip-btn" aria-pressed={hide} disabled={!hideNsfw.ready} onClick={() => hideNsfw.set(!hide)}>
          Hide NSFW
        </button>
      </div>

      {available.isError ? <InlineError message={describeError(available.error)} onRetry={() => void available.refetch()} /> : null}
      {installPlan.isError ? <InlineError message={describeError(installPlan.error)} /> : null}
      {updatePlan.isError ? <InlineError message={describeError(updatePlan.error)} /> : null}
      {updateError ? <InlineError message={updateError} /> : null}
      {installPlan.isFetching || updatePlan.isFetching ? (
        <div className="note note--info" role="status">
          <Loader size={20} label="Checking the package" />
          <span>Checking the package…</span>
        </div>
      ) : null}
      {available.isPending ? <Loading label="Loading sources" /> : null}

      <ul className="list" data-testid="source-list">
        {shown.map((pkg) => (
          <SourceRow
            key={pkg.pkgId}
            name={pkg.name}
            subtitle={
              <>
                <span>{langsOf(pkg).map(languageTag).join(', ')}</span>
                <span>{`v${pkg.version}`}</span>
                <span>{pkg.domains[0] ?? ''}</span>
              </>
            }
            chips={
              <>
                <ContentWarningChip warning={pkg.contentWarning} />
                <ContentTypeChip type={pkg.contentType} />
                {pkg.state === 'installed' ? (
                  <>
                    <Chip tone="brand">Installed</Chip>
                    <Check size={18} strokeWidth={1.5} aria-hidden="true" />
                  </>
                ) : null}
                {pkg.state === 'update' ? <Chip tone="grid">Update</Chip> : null}
              </>
            }
            action={
              pkg.state === 'available' ? (
                <button type="button" className="btn btn--primary btn--sm btn--touch" aria-label={`Install ${pkg.name}`} onClick={() => setInstallTarget(pkg.pkgId)}>
                  Install
                </button>
              ) : pkg.state === 'update' ? (
                <button type="button" className="btn btn--primary btn--sm btn--touch" aria-label={`Review update of ${pkg.name}`} onClick={() => review(pkg)}>
                  Review
                </button>
              ) : null
            }
          />
        ))}
      </ul>
      {!available.isPending && shown.length === 0 && !available.isError ? <p className="screen__hint">{all.length === 0 ? 'This repository has no sources.' : 'No sources match.'}</p> : null}
      <p className="help">
        Sources can be written by anyone. <Link to={browseRoutes.repositories}>Back to repositories</Link>
      </p>
      <div className="btns btns--stack">
        <button type="button" className="btn btn--danger" onClick={() => setRemoving(true)}>
          Remove repository
        </button>
      </div>
      {removing ? <RemoveRepository repo={repo} onClose={() => setRemoving(false)} onRemoved={() => navigate(browseRoutes.repositories)} /> : null}

      {installPlan.data ? (
        <InstallSheet
          plan={installPlan.data}
          installing={install.isPending}
          error={install.isError ? describeError(install.error) : null}
          onCancel={closeInstall}
          onInstall={() => install.mutate(installPlan.data, { onSuccess: closeInstall })}
        />
      ) : null}
      {updatePlan.data ? (
        <UpdateApproval
          plan={updatePlan.data}
          applying={applyUpdate.isPending}
          error={applyUpdate.isError ? describeError(applyUpdate.error) : null}
          onCancel={closeUpdate}
          onApprove={() => applyUpdate.mutate(updatePlan.data, { onSuccess: closeUpdate })}
        />
      ) : null}
    </PullToRefresh>
    </main>
  );
}
