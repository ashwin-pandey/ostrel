import { RotateCcw, Share2, ShieldCheck } from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Loader } from '../../brand/Loader';
import { ScreenBar } from '../../components/ScreenBar';
import { usePlatform } from '../../platform/Platform';
import { browseRoutes, moreRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { useCreateBackup } from './queries';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Backup and restore (mock 33). A backup holds the library, categories, history and the repository address list,
 * never content or cached images. Restoring never installs a source and never adds a repository: each one waits
 * until the user goes through the consent flow again.
 */
export function Backup() {
  const core = useCore();
  const platform = usePlatform();
  const create = useCreateBackup();
  const restore = useMutation({
    mutationFn: async () => {
      const file = await platform.pickFile();
      if (!file) return null;
      return core.backup.restore(file.bytes);
    },
  });
  const result = restore.data;
  const parts = result
    ? [result.categories > 0 ? plural(result.categories, 'category', 'categories') : '', result.library > 0 ? plural(result.library, 'library entry', 'library entries') : '', result.history > 0 ? plural(result.history, 'history entry', 'history entries') : ''].filter(Boolean)
    : [];

  return (
    <main className="screen">
      <ScreenBar title="Backup and restore" back={{ to: moreRoutes.root, label: 'More' }} />
      <ul className="list">
        <li>
          <button type="button" className="row row--button" disabled={create.isPending} aria-busy={create.isPending ? true : undefined} onClick={() => create.mutate()}>
            {create.isPending ? <Loader size={22} decorative /> : <Share2 size={22} strokeWidth={1.5} aria-hidden="true" />}
            <span className="grow">
              <span className="t">Create backup</span>
              <span className="s">Save to Files or share</span>
            </span>
          </button>
        </li>
        <li>
          <button type="button" className="row row--button" disabled={restore.isPending} aria-busy={restore.isPending ? true : undefined} onClick={() => restore.mutate()}>
            {restore.isPending ? <Loader size={22} decorative /> : <RotateCcw size={22} strokeWidth={1.5} aria-hidden="true" />}
            <span className="grow">
              <span className="t">Restore backup</span>
              <span className="s">Choose a backup file</span>
            </span>
          </button>
        </li>
      </ul>
      <div className="note note--info">
        <ShieldCheck size={18} strokeWidth={1.5} aria-hidden="true" />
        <span>Restoring never installs sources. You will see the notice again and confirm each repository.</span>
      </div>
      <p className="help">A backup holds your library, categories, history and the list of repository addresses, never content or cached images.</p>

      {create.isSuccess ? (
        <div className="note note--info" role="status">
          <span>Backup created. Choose where to keep it.</span>
        </div>
      ) : null}
      {create.isError ? (
        <div className="note note--err" role="alert">
          <span>The backup could not be created. Try again.</span>
        </div>
      ) : null}
      {restore.isError ? (
        <div className="note note--err" role="alert">
          <span>That file could not be restored. Check that it is an Ostrel backup.</span>
        </div>
      ) : null}

      {result ? (
        <>
          <div className="note note--info" role="status">
            <span>{parts.length > 0 ? `Restored ${parts.join(', ')}.` : result.pendingRepos.length > 0 ? 'Nothing else to restore.' : 'Nothing to restore from this file.'}</span>
          </div>
          {result.pendingRepos.length > 0 ? (
            <>
              <div className="sh">Repositories waiting for you</div>
              <ul className="list" aria-label="Repositories waiting for you">
                {result.pendingRepos.map((repo) => (
                  <li key={repo.url} className="row">
                    <span className="grow">
                      <span className="t">{repo.name}</span>
                      <span className="s mono">{repo.url}</span>
                    </span>
                    <Link to={browseRoutes.add} state={{ url: repo.url }} className="btn btn--primary btn--sm" aria-label={`Add ${repo.name}`}>
                      Add
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </main>
  );
}
