import { Loader } from '../../brand/Loader';
import { ChevronRight, Package, Plus, RefreshCw } from 'lucide-react';
import { useRef, useState } from 'react';
import type { Repo } from '@ostrel/core';
import { Link } from 'react-router';
import { Chip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { useAutoDismiss } from '../../lib/auto-dismiss';
import { formatAgo, hostOf } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { RemoveRepository } from './RemoveRepository';
import { useAvailable, useRefreshRepos, useRepos } from './queries';

const LONG_PRESS_MS = 500;
/** Width of the Remove action a swipe reveals, how far a swipe must go to leave it open, and when a drag counts as a direction. */
const ACTION_WIDTH = 96;
const OPEN_AT = 48;
const AXIS_LOCK = 8;

/**
 * One repository as a single tappable card: name, kind, how many extensions or sources, when it was last refreshed, the
 * key-changed warning when it applies, and a chevron. There is no delete button in the list: a swipe to the left reveals Remove
 * (and a long press asks the same), and the repository page has the Remove repository button for keyboard and screen reader users.
 */
function RepoRow({ repo, open, onOpenChange, onRemove }: { repo: Repo; open: boolean; onOpenChange: (open: boolean) => void; onRemove: () => void }) {
  const available = useAvailable(repo.id, !repo.keyChanged);
  const count = available.data?.length;
  const apk = repo.kind === 'apk';
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const swallowClick = useRef(false);
  const touch = useRef<{ x: number; y: number; base: number; axis: 'x' | 'y' | null } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const offset = drag ?? (open ? -ACTION_WIDTH : 0);
  const noun = apk ? (count === 1 ? 'extension' : 'extensions') : count === 1 ? 'source' : 'sources';
  return (
    <li className="repo-swipe">
      {offset < 0 ? (
        <div className="repo-swipe__action">
          <button type="button" className="repo-swipe__remove" aria-label={`Remove ${repo.name}`} onClick={onRemove}>
            Remove
          </button>
        </div>
      ) : null}
      <Link
        to={browseRoutes.repo(repo.id)}
        className={`repo-card${repo.keyChanged ? ' repo-card--rust' : ''}${drag !== null ? ' repo-card--dragging' : ''}`}
        style={{ transform: offset === 0 ? undefined : `translateX(${offset}px)` }}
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
        onTouchStart={(e) => {
          const t = e.touches[0];
          if (t) touch.current = { x: t.clientX, y: t.clientY, base: open ? -ACTION_WIDTH : 0, axis: null };
        }}
        onTouchMove={(e) => {
          const start = touch.current;
          const t = e.touches[0];
          if (!start || !t) return;
          const dx = t.clientX - start.x;
          const dy = t.clientY - start.y;
          if (start.axis === null && (Math.abs(dx) > AXIS_LOCK || Math.abs(dy) > AXIS_LOCK)) start.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
          if (start.axis === 'x') {
            clear(); // a swipe is not a long press
            setDrag(Math.min(0, Math.max(-ACTION_WIDTH, start.base + dx)));
          } else if (start.axis === 'y') clear();
        }}
        onTouchEnd={() => {
          const start = touch.current;
          touch.current = null;
          if (start?.axis === 'x' && drag !== null) {
            swallowClick.current = true; // the finger lifting after a swipe must not open the repository
            onOpenChange(drag < -OPEN_AT);
          }
          setDrag(null);
        }}
        onTouchCancel={() => {
          touch.current = null;
          setDrag(null);
        }}
        onContextMenu={(e) => e.preventDefault()}
        onClick={(e) => {
          if (swallowClick.current || open) {
            e.preventDefault();
            swallowClick.current = false;
            if (open) onOpenChange(false);
          }
        }}
      >
        <Package size={24} strokeWidth={1.5} aria-hidden="true" />
        <span className="grow">
          <span className="repo-card__title">
            <span className="t">{repo.name}</span>
            <Chip tone={apk ? 'brand' : 'ink'}>{apk ? 'Android extensions' : 'Signed catalog'}</Chip>
            {repo.keyChanged ? <Chip tone="rust">Key changed</Chip> : null}
          </span>
          <span className="repo-card__meta">
            <span>{hostOf(repo.url)}</span>
            {repo.keyChanged ? <span>sources hidden</span> : count !== undefined ? <span>{`${count} ${noun}`}</span> : null}
            <span>{repo.lastRefreshedAt !== null ? `Refreshed ${formatAgo(Date.now(), repo.lastRefreshedAt)}` : 'Not refreshed yet'}</span>
          </span>
        </span>
        <ChevronRight className="repo-card__chevron" size={20} strokeWidth={1.5} aria-hidden="true" />
      </Link>
    </li>
  );
}

/** Browse > Repositories (mock 03). Repositories are never added automatically and none is suggested. */
export function Repositories() {
  const repos = useRepos();
  const refresh = useRefreshRepos();
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [openId, setOpenId] = useState<number | null>(null); // the row whose Remove action a swipe revealed
  useAutoDismiss(refresh.isSuccess, refresh.reset); // the success notice does not stay on screen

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
      {refresh.isError ? <InlineError message={describeError(refresh.error)} onDismiss={refresh.reset} /> : null}
      <ul className="list">
        {repos.data.map((repo) => (
          <RepoRow
            key={repo.id}
            repo={repo}
            open={openId === repo.id}
            onOpenChange={(open) => setOpenId(open ? repo.id : openId === repo.id ? null : openId)}
            onRemove={() => {
              setOpenId(null);
              setRemoveId(repo.id);
            }}
          />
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
