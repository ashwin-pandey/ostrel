import { Languages } from 'lucide-react';
import { useState } from 'react';
import { Sheet } from '../../components/Sheet';
import { SearchField } from '../../components/SearchField';
import { languageName, languageTag } from '../../lib/format';
import { languageSummary } from '../../lib/language-filter';

function nativeName(code: string): string {
  if (code === 'all') return '';
  try {
    return new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? '';
  } catch {
    return '';
  }
}

/**
 * One compact button for the language choice of a list, which opens a sheet: a search field, the languages as a checkable list with
 * how many sources each has, Select all and Clear. Nothing checked shows everything.
 */
export function LanguageFilter({ counts, selected, onChange }: { counts: Map<string, number>; selected: string[]; onChange: (languages: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const offered = [...counts.keys()];
  const summary = languageSummary(selected, offered);
  const q = query.trim().toLowerCase();
  const rows = offered
    .map((code) => ({ code, name: languageName(code), native: nativeName(code) }))
    .filter((r) => q === '' || r.name.toLowerCase().includes(q) || r.native.toLowerCase().includes(q) || r.code.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name));
  const toggle = (code: string) => onChange(selected.includes(code) ? selected.filter((c) => c !== code) : [...selected, code]);

  return (
    <>
      <button type="button" className="chip-btn chip-btn--icon" aria-haspopup="dialog" aria-label={`Languages: ${summary}`} onClick={() => setOpen(true)}>
        <Languages size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{summary}</span>
      </button>
      {open ? (
        <Sheet
          title="Languages"
          onClose={() => {
            setOpen(false);
            setQuery('');
          }}
        >
          <SearchField label="Search languages" value={query} onChange={setQuery} />
          <div className="toolbar toolbar--split">
            <button type="button" className="btn btn--sm" onClick={() => onChange(offered)}>
              Select all
            </button>
            <button type="button" className="btn btn--sm" onClick={() => onChange([])}>
              Clear
            </button>
          </div>
          {rows.length === 0 ? (
            <p className="screen__hint">No language matches.</p>
          ) : (
            <ul className="list" role="group" aria-label="Languages">
              {rows.map((r) => {
                const n = counts.get(r.code) ?? 0;
                const id = `lang-${r.code}`;
                return (
                  <li key={r.code} className="row">
                    <label className="grow t" htmlFor={id}>
                      {r.name}
                      <span className="s">{[r.native && r.native !== r.name ? r.native : null, languageTag(r.code), `${n} source${n === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}</span>
                    </label>
                    <input id={id} type="checkbox" checked={selected.includes(r.code)} onChange={() => toggle(r.code)} />
                  </li>
                );
              })}
            </ul>
          )}
          <div className="btns btns--stack">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => {
                setOpen(false);
                setQuery('');
              }}
            >
              Done
            </button>
          </div>
        </Sheet>
      ) : null}
    </>
  );
}
