import { Loader } from '../../brand/Loader';
import { Package, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Repo } from '@ostrel/core';
import { Link } from 'react-router';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { formatAgo, hostOf } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { RemoveRepository } from './RemoveRepository';
import { useAvailable, useRefreshRepos, useRepos } from './queries';

const LONG_PRESS_MS = 500;

function RepoRow({ repo, onRemove }: { repo: Repo; onRemove: () => void }) {
  const available = useAvailable(repo.id, !repo.keyChanged);
  const count = available.data?.length;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swallowClick = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  return (
    <li className="row-with-action">
      <Link
        to={browseRoutes.repo(repo.id)}
        className={`row${repo.keyChanged ? ' row--rust' : ''}`}
        onPointerDown={() => {
          swallowClick.current = false;
          clear();
          timer.current = setTimeout(() => {
            timer.current = null;
            swallowClick.current = true;
            onRemove();
          }, LONG_PRESS_MS);
        }}
        onPointerUp={clear}
        onPointerCancel={clear}
        onPointerLeave={clear}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => {
          if (swallowClick.current) e.preventDefault();
        }}
      >
        <Package size={22} strokeWidth={1.5} aria-hidden="true" />
        <span className="grow">
          <span className="t">{repo.name}</span>
          <span className="s">
            <span>{hostOf(repo.url)}</span>
            {repo.keyChanged ? <span>sources hidden</span> : count !== undefined ? <span>{count === 1 ? '1 source' : `${count} sources`}</span> : null}
          </span>
        </span>
        {repo.keyChanged ? <Chip tone="rust">Key changed</Chip> : <Chip tone="leaf">Key pinned</Chip>}
      </Link>
      <button type="button" className="icon-btn" aria-label={`Remove ${repo.name}`} onClick={onRemove}>
        <Trash2 size={20} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </li>
  );
}

/** Browse > Repositories (mock 03). Repositories are never added automatically and none is suggested. */
export function Repositories() {
  const repos = useRepos();
  const refresh = useRefreshRepos();
  const [removeId, setRemoveId] = useState<number | null>(null);

  if (repos.isError) return <InlineError message={describeError(repos.error)} onRetry={() => void repos.refetch()} />;
  if (!repos.data) return null;
  if (repos.data.length === 0) {
    return (
      <EmptyState Icon={Package} title="No repositories yet" text="A repository is a list of sources. You choose which one to add.">
        <Link to={browseRoutes.add} className="btn btn--primary btn--block">
          <Plus size={18} strokeWidth={1.5} aria-hidden="true" />
          Add repository
        </Link>
      </EmptyState>
    );
  }

  const refreshedAt = Math.max(0, ...repos.data.map((r) => r.lastRefreshedAt ?? 0));
  const changed = refresh.data?.filter((r) => r === 'key-changed').length ?? 0;
  return (
    <PullToRefresh onRefresh={() => refresh.mutateAsync(repos.data.map((r) => r.id))}>
      <div className="toolbar">
        <button type="button" className="btn btn--sm" aria-label="Refresh" disabled={refresh.isPending} aria-busy={refresh.isPending ? true : undefined} onClick={() => refresh.mutate(repos.data.map((r) => r.id))}>
          {refresh.isPending ? <Loader size={16} decorative /> : <RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" />}
          Refresh
        </button>
      </div>
      {refresh.isSuccess ? (
        <div className="note note--info" role="status">
          <span>{changed > 0 ? `The signing key changed for ${changed} ${changed === 1 ? 'repository' : 'repositories'}. Their sources are hidden.` : 'Repositories refreshed.'}</span>
        </div>
      ) : null}
      {refresh.isError ? <InlineError message={describeError(refresh.error)} /> : null}
      <ul className="list">
        {repos.data.map((repo) => (
          <RepoRow key={repo.id} repo={repo} onRemove={() => setRemoveId(repo.id)} />
        ))}
      </ul>
      <p className="help">{refreshedAt > 0 ? `Refreshed ${formatAgo(Date.now(), refreshedAt)}. ` : 'Not refreshed yet. '}Repositories are never added automatically.</p>
      {removeId !== null && repos.data.find((r) => r.id === removeId) ? <RemoveRepository repo={repos.data.find((r) => r.id === removeId)!} onClose={() => setRemoveId(null)} /> : null}
      <div className="floating-action">
        <Link to={browseRoutes.add} className="btn btn--primary btn--block">
          <Plus size={18} strokeWidth={1.5} aria-hidden="true" />
          Add repository
        </Link>
      </div>
    </PullToRefresh>
  );
}
