import { ChevronDown, ChevronUp, Eye, EyeOff, FolderOpen, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { ScreenBar } from '../../components/ScreenBar';
import { Sheet } from '../../components/Sheet';
import { moreRoutes } from '../../routes';
import { describeError } from '../browse/errors';
import { useCategories, useCategoryActions } from './queries';

type Editing = { kind: 'new' } | { kind: 'actions'; id: number } | { kind: 'rename'; id: number; name: string } | { kind: 'delete'; id: number; name: string } | null;

function NameSheet({ title, initial, onSave, onClose }: { title: string; initial: string; onSave: (name: string) => Promise<unknown>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed === '' || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await onSave(trimmed);
      onClose();
    } catch {
      setFailed(true);
      setSaving(false);
    }
  };
  return (
    <Sheet title={title} onClose={saving ? undefined : onClose}>
      <form onSubmit={submit}>
        <label className="sh" htmlFor="category-name">
          Name
        </label>
        <input id="category-name" className="field" type="text" autoComplete="off" autoFocus value={name} onChange={(e) => setName(e.target.value)} />
        {failed ? (
          <div className="note note--err" role="alert">
            <span>That category could not be saved. Names must be unique.</span>
          </div>
        ) : null}
        <div className="btns">
          <button type="button" className="btn" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={name.trim() === '' || saving}>
            Save
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/** Reorder, rename, hide and delete categories (mock 12). Hidden ones do not show in the Library tabs. */
export function Categories() {
  const categories = useCategories();
  const actions = useCategoryActions();
  const [editing, setEditing] = useState<Editing>(null);
  const list = [...(categories.data ?? [])].sort((a, b) => a.sort - b.sort);

  const move = (index: number, by: -1 | 1) => {
    const ids = list.map((c) => c.id);
    const other = index + by;
    [ids[index], ids[other]] = [ids[other] as number, ids[index] as number];
    actions.reorder.mutate(ids);
  };

  return (
    <main className="screen">
      <ScreenBar
        title="Categories"
        back={{ to: moreRoutes.root, label: 'More' }}
        actions={
          <button type="button" className="icon-btn" aria-label="Add category" onClick={() => setEditing({ kind: 'new' })}>
            <Plus size={22} strokeWidth={1.5} aria-hidden="true" />
          </button>
        }
      />
      {categories.isError ? <InlineError message={describeError(categories.error)} onRetry={() => void categories.refetch()} /> : null}
      {categories.data && list.length === 0 ? <EmptyState Icon={FolderOpen} title="No categories yet" text="Categories help you sort your library.">
          <button type="button" className="btn btn--primary" onClick={() => setEditing({ kind: 'new' })}>
            New category
          </button>
        </EmptyState> : null}
      {list.length > 0 ? (
        <ul className="list" aria-label="Categories">
          {list.map((c) => (
            <li key={c.id} className="row">
              <span className="grow row__name">
                <h2 className="t">{c.name}</h2>
              </span>
              <button type="button" className="icon-btn" aria-label={`${c.hidden ? 'Show' : 'Hide'} ${c.name}`} aria-pressed={c.hidden} onClick={() => actions.setHidden.mutate({ id: c.id, hidden: !c.hidden })}>
                {c.hidden ? <EyeOff size={20} strokeWidth={1.5} aria-hidden="true" /> : <Eye size={20} strokeWidth={1.5} aria-hidden="true" />}
              </button>
              <button type="button" className="icon-btn" aria-label={`Actions for ${c.name}`} aria-haspopup="dialog" onClick={() => setEditing({ kind: 'actions', id: c.id })}>
                <MoreHorizontal size={20} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="help">The eye shows or hides a category in the Library. Use the three dots to rename, reorder or delete one.</p>

      {editing?.kind === 'actions' ? (
        (() => {
          const index = list.findIndex((c) => c.id === editing.id);
          const current = list[index];
          if (!current) return null;
          return (
            <Sheet title={current.name} subtitle="Category" onClose={() => setEditing(null)}>
              <div className="sheet__actions">
                <button type="button" className="btn btn--block" onClick={() => setEditing({ kind: 'rename', id: current.id, name: current.name })}>
                  <Pencil size={18} strokeWidth={1.5} aria-hidden="true" />
                  Rename
                </button>
                <button
                  type="button"
                  className="btn btn--block"
                  disabled={index === 0}
                  onClick={() => {
                    move(index, -1);
                    setEditing(null);
                  }}
                >
                  <ChevronUp size={18} strokeWidth={1.5} aria-hidden="true" />
                  Move up
                </button>
                <button
                  type="button"
                  className="btn btn--block"
                  disabled={index === list.length - 1}
                  onClick={() => {
                    move(index, 1);
                    setEditing(null);
                  }}
                >
                  <ChevronDown size={18} strokeWidth={1.5} aria-hidden="true" />
                  Move down
                </button>
                <button type="button" className="btn btn--block btn--danger" onClick={() => setEditing({ kind: 'delete', id: current.id, name: current.name })}>
                  <Trash2 size={18} strokeWidth={1.5} aria-hidden="true" />
                  Delete
                </button>
              </div>
            </Sheet>
          );
        })()
      ) : null}
      {editing?.kind === 'new' ? <NameSheet title="New category" initial="" onSave={(name) => actions.create.mutateAsync(name)} onClose={() => setEditing(null)} /> : null}
      {editing?.kind === 'rename' ? <NameSheet title="Rename category" initial={editing.name} onSave={(name) => actions.rename.mutateAsync({ id: editing.id, name })} onClose={() => setEditing(null)} /> : null}
      {editing?.kind === 'delete' ? (
        <Sheet title="Delete this category?" subtitle="The series in it stay in your library." onClose={() => setEditing(null)}>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => {
                actions.remove.mutate(editing.id);
                setEditing(null);
              }}
            >
              Delete
            </button>
          </div>
        </Sheet>
      ) : null}
    </main>
  );
}
