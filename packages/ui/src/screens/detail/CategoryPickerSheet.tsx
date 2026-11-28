import { useState } from 'react';
import type { Category } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';

/** Choosing categories while adding a series to the library. Nothing is preselected. */
export function CategoryPickerSheet({ categories, busy, onAdd, onClose }: { categories: Category[]; busy: boolean; onAdd: (ids: number[]) => void; onClose: () => void }) {
  const [picked, setPicked] = useState<number[]>([]);
  const toggle = (id: number) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  return (
    <Sheet title="Add to library" subtitle="Pick categories, or none to keep it in All." onClose={busy ? undefined : onClose}>
      <ul className="pick-list">
        {categories.map((c) => (
          <li key={c.id}>
            <label className="pick-row">
              <input type="checkbox" checked={picked.includes(c.id)} onChange={() => toggle(c.id)} />
              {c.name}
            </label>
          </li>
        ))}
      </ul>
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" disabled={busy} onClick={() => onAdd(picked)}>
          Add
        </button>
      </div>
    </Sheet>
  );
}
