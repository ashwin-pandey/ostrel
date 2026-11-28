import { useState } from 'react';
import type { FilterDef, FilterValues } from '@ostrel/shared';
import { Sheet } from '../../components/Sheet';

type Value = FilterValues[string];
type KeyedDef = Exclude<FilterDef, { type: 'header' | 'separator' }>;
type Tri = { include: string[]; exclude: string[] };

const asTri = (v: Value | undefined): Tri => (v && typeof v === 'object' && !Array.isArray(v) && 'include' in v ? v : { include: [], exclude: [] });
const asSort = (v: Value | undefined): { value: string; ascending: boolean } | null => (v && typeof v === 'object' && !Array.isArray(v) && 'value' in v ? v : null);
const triState = (t: Tri, option: string): 'included' | 'excluded' | 'not set' => (t.include.includes(option) ? 'included' : t.exclude.includes(option) ? 'excluded' : 'not set');

/** Turns what the user set into the values sent to the source: only set choices, in the source's option order. */
function collect(defs: FilterDef[], draft: FilterValues): FilterValues {
  const out: FilterValues = {};
  for (const def of defs) {
    if (def.type === 'header' || def.type === 'separator') continue;
    const v = draft[def.key];
    if (v === undefined) continue;
    if (def.type === 'select') {
      if (typeof v === 'string' && v !== '' && v !== def.default) out[def.key] = v;
    } else if (def.type === 'multi') {
      const chosen = Array.isArray(v) ? def.options.map((o) => o.value).filter((o) => v.includes(o)) : [];
      if (chosen.length > 0) out[def.key] = chosen;
    } else if (def.type === 'toggle') {
      if (v === true) out[def.key] = true;
    } else if (def.type === 'tristate') {
      const t = asTri(v);
      const order = (list: string[]) => def.options.map((o) => o.value).filter((o) => list.includes(o));
      if (t.include.length > 0 || t.exclude.length > 0) out[def.key] = { include: order(t.include), exclude: order(t.exclude) };
    } else if (def.type === 'sort') {
      const s = asSort(v);
      if (s && (s.value !== def.default?.value || s.ascending !== def.default?.ascending)) out[def.key] = s;
    } else if (typeof v === 'string' && v.trim() !== '') {
      out[def.key] = v.trim();
    }
  }
  return out;
}

export type SourceFiltersProps = {
  defs: FilterDef[];
  values: FilterValues;
  onApply: (values: FilterValues) => void;
  onReset: () => void;
  onClose: () => void;
};

/**
 * Renders the filters a source defines (`getFilters`): select, multi, toggle, text, tristate, sort, and the layout-only
 * header and separator. The labels and options come from the source and are shown as plain text only (mock 15).
 */
export function SourceFilters({ defs, values, onApply, onReset, onClose }: SourceFiltersProps) {
  const [draft, setDraft] = useState<FilterValues>(values);
  const set = (key: string, value: Value) => setDraft((d) => ({ ...d, [key]: value }));

  const renderDef = (def: KeyedDef) => {
    const current: Value | undefined = draft[def.key] ?? (def.type === 'select' || def.type === 'text' ? def.default : undefined);
    const titleId = `fl-${def.key}`;
    if (def.type === 'select')
      return (
        <div key={def.key}>
          <div className="sheet__section" id={titleId}>
            {def.label}
          </div>
          <ul className="list" role="radiogroup" aria-labelledby={titleId}>
            {def.options.map((o) => (
              <li key={o.value} className="row">
                <label className="grow t" htmlFor={`fo-${def.key}-${o.value}`}>
                  {o.label}
                </label>
                <input id={`fo-${def.key}-${o.value}`} type="radio" name={`f-${def.key}`} checked={current === o.value} onChange={() => set(def.key, o.value)} />
              </li>
            ))}
          </ul>
        </div>
      );
    if (def.type === 'multi') {
      const chosen = Array.isArray(current) ? current : [];
      return (
        <div key={def.key}>
          <div className="sheet__section" id={titleId}>
            {def.label}
          </div>
          <div className="chips" role="group" aria-labelledby={titleId}>
            {def.options.map((o) => {
              const on = chosen.includes(o.value);
              return (
                <button key={o.value} type="button" className="chip-btn" aria-pressed={on} onClick={() => set(def.key, on ? chosen.filter((x) => x !== o.value) : [...chosen, o.value])}>
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    if (def.type === 'tristate') {
      const tri = asTri(current);
      const cycle = (option: string) => {
        const state = triState(tri, option);
        const next: Tri = {
          include: tri.include.filter((x) => x !== option),
          exclude: tri.exclude.filter((x) => x !== option),
        };
        if (state === 'not set') next.include.push(option);
        else if (state === 'included') next.exclude.push(option);
        set(def.key, next);
      };
      return (
        <div key={def.key}>
          <div className="sheet__section" id={titleId}>
            {def.label}
          </div>
          <div className="chips" role="group" aria-labelledby={titleId}>
            {def.options.map((o) => {
              const state = triState(tri, o.value);
              return (
                <button key={o.value} type="button" className={`chip-btn chip-btn--${state.replace(' ', '-')}`} aria-label={`${o.label}: ${state}`} onClick={() => cycle(o.value)}>
                  {o.label}
                </button>
              );
            })}
          </div>
        </div>
      );
    }
    if (def.type === 'sort') {
      const s = asSort(current) ?? def.default ?? { value: def.options[0]?.value ?? '', ascending: true };
      return (
        <div key={def.key}>
          <div className="sheet__section" id={titleId}>
            {def.label}
          </div>
          <ul className="list" role="radiogroup" aria-labelledby={titleId}>
            {def.options.map((o) => (
              <li key={o.value} className="row">
                <label className="grow t" htmlFor={`fo-${def.key}-${o.value}`}>
                  {o.label}
                </label>
                <input id={`fo-${def.key}-${o.value}`} type="radio" name={`f-${def.key}`} checked={s.value === o.value} onChange={() => set(def.key, { ...s, value: o.value })} />
              </li>
            ))}
          </ul>
          <div className="seg" role="group" aria-label={`${def.label} direction`}>
            {([true, false] as const).map((asc) => (
              <button key={String(asc)} type="button" aria-pressed={s.ascending === asc} className={s.ascending === asc ? 'on' : undefined} onClick={() => set(def.key, { ...s, ascending: asc })}>
                {asc ? 'Ascending' : 'Descending'}
              </button>
            ))}
          </div>
        </div>
      );
    }
    if (def.type === 'toggle')
      return (
        <ul key={def.key} className="list">
          <li className="row">
            <label className="grow t" htmlFor={`ft-${def.key}`}>
              {def.label}
            </label>
            <input id={`ft-${def.key}`} type="checkbox" className="switch" checked={current === true} onChange={(e) => set(def.key, e.target.checked)} />
          </li>
        </ul>
      );
    return (
      <div key={def.key}>
        <label className="sheet__section" htmlFor={`fx-${def.key}`}>
          {def.label}
        </label>
        <input id={`fx-${def.key}`} className="field" type="text" autoComplete="off" value={typeof current === 'string' ? current : ''} onChange={(e) => set(def.key, e.target.value)} />
      </div>
    );
  };

  return (
    <Sheet title="Filters" onClose={onClose}>
      {defs.map((def, i) => (def.type === 'header' ? <div key={`h${i}`} className="sheet__section">{def.label}</div> : def.type === 'separator' ? <hr key={`s${i}`} className="sheet__rule" /> : renderDef(def)))}
      <div className="btns">
        <button type="button" className="btn" onClick={onReset}>
          Reset
        </button>
        <button type="button" className="btn btn--primary" onClick={() => onApply(collect(defs, draft))}>
          Apply
        </button>
      </div>
    </Sheet>
  );
}
