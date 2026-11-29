import type { Repo } from '@ostrel/core';
import { BusyButton } from '../../components/BusyButton';
import { InlineError } from '../../components/InlineError';
import { Sheet } from '../../components/Sheet';
import { describeError } from './errors';
import { usePkgRows, useRemoveRepo } from './queries';

/**
 * The confirmation before a repository goes. It states what core really does (`repos.remove`): the repository and its
 * cached catalog are deleted, the sources installed from it are switched off but stay installed, and library rows and
 * reading history are never touched. Adding the repository again goes through the notice and consent again.
 */
export function RemoveRepository({ repo, onClose, onRemoved }: { repo: Repo; onClose: () => void; onRemoved?: () => void }) {
  const pkgs = usePkgRows();
  const remove = useRemoveRepo();
  const count = (pkgs.data ?? []).filter((p) => p.repoId === repo.id).length;

  return (
    <Sheet title={`Remove ${repo.name}?`} {...(remove.isPending ? {} : { onClose })}>
      <p className="help">
        {count === 0 ? 'No sources are installed from it.' : `${count} installed ${count === 1 ? 'source' : 'sources'} from it will be switched off, not uninstalled.`} Your library and reading history are kept. Adding the
        repository again shows the notice and asks you to confirm again.
      </p>
      {remove.isError ? <InlineError message={describeError(remove.error)} /> : null}
      <div className="btns">
        <button type="button" className="btn" disabled={remove.isPending} onClick={onClose}>
          Cancel
        </button>
        <BusyButton
          pending={remove.isPending}
          className="btn btn--danger"
          onClick={() =>
            remove.mutate(repo.id, {
              onSuccess: () => {
                onClose();
                onRemoved?.();
              },
            })
          }
        >
          {remove.isPending ? 'Removing…' : 'Remove'}
        </BusyButton>
      </div>
    </Sheet>
  );
}
