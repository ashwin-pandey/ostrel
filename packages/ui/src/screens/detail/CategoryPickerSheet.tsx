import { useId, useState } from 'react';
import type { Category } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';

/**
 * Choosing the categories of a series: while adding it to the library (nothing preselected) or later, for a series that is
 * already there (`initial` are its current ones). A new category can be created right here and is ticked at once.
 */
export function CategoryPickerSheet({
  title = 'Add to library',
  subtitle = 'Pick categories, or none to keep it in All.',
  confirmLabel = 'Add',
  categories,
  initial = [],
  busy,
  error,
  onConfirm,
  onCreate,
  onClose,
}: {
  title?: string;
  subtitle?: string;
  confirmLabel?: string;
  categories: Category[];
  initial?: number[];
  busy: boolean;
  error?: string;
  onConfirm: (ids: number[]) => void;
  onCreate?: (name: string) => Promise<Category>;
  onClose: () => void;
}) {
  const fieldId = useId();
  const [list, setList] = useState(categories);
  const [picked, setPicked] = useState<number[]>(initial);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createFailed, setCreateFailed] = useState(false);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  const create = async () => {
    const trimmed = name.trim();
    if (!onCreate || trimmed === '' || creating) return;
    setCreating(true);
    setCreateFailed(false);
    try {
      const made = await onCreate(trimmed);
      setList((l) => [...l, made]);
      setPicked((p) => (p.includes(made.id) ? p : [...p, made.id]));
      setName('');
    } catch {
      setCreateFailed(true);
    } finally {
      setCreating(false);
    }
  };

  return (
    <Sheet title={title} subtitle={subtitle} onClose={busy ? undefined : onClose}>
      {list.length === 0 ? <p className="help">No categories yet.{onCreate ? ' Create one below.' : ''}</p> : null}
      <ul className="pick-list">
        {list.map((c) => (
          <li key={c.id}>
            <label className="pick-row">
              <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
              {c.name}
            </label>
          </li>
        ))}
      </ul>
      {onCreate ? (
        <div className="pick-new">
          <label className="sh" htmlFor={fieldId}>
            New category
          </label>
          <div className="pick-new__row">
            <input
              id={fieldId}
              className="field"
              type="text"
              autoComplete="off"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void create();
                }
              }}
            />
            <button type="button" className="btn" disabled={name.trim() === '' || creating} onClick={() => void create()}>
              Create
            </button>
          </div>
          {createFailed ? (
            <div className="note note--err" role="alert">
              <span>That category could not be created. Names must be unique.</span>
            </div>
          ) : null}
        </div>
      ) : null}
      {error ? (
        <div className="note note--err" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => onConfirm(picked)}>
          {confirmLabel}
        </button>
      </div>
    </Sheet>
  );
}
