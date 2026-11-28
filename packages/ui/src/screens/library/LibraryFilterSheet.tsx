import { useState } from 'react';
import type { LibraryQuery } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';

type Tab = 'Filter' | 'Sort' | 'Display';
const FILTERS: { key: keyof LibraryQuery['filters']; label: string }[] = [
  { key: 'downloaded', label: 'Downloaded' },
  { key: 'unread', label: 'Unread' },
  { key: 'started', label: 'Started' },
  { key: 'completed', label: 'Completed' },
];
const SORTS: { key: LibraryQuery['sort']; label: string }[] = [
  { key: 'alpha', label: 'Alphabetical' },
  { key: 'lastRead', label: 'Last read' },
  { key: 'latestChapter', label: 'Latest chapter' },
  { key: 'unreadCount', label: 'Unread count' },
];
const COLUMNS = [2, 3, 4, 5];

/** "English" for "en"; the code itself when the platform does not know it. */
function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
  } catch {
    return code;
  }
}

export type LibraryFilterSheetProps = {
  filters: LibraryQuery['filters'];
  sort: LibraryQuery['sort'];
  direction: LibraryQuery['direction'];
  columns: number;
  onFilters: (filters: LibraryQuery['filters']) => void;
  /** Languages of the installed sources; the section shows only when there is a choice (two or more). */
  languages: string[];
  selectedLanguages: string[];
  onLanguages: (languages: string[]) => void;
  onSort: (sort: LibraryQuery['sort']) => void;
  onDirection: (direction: LibraryQuery['direction']) => void;
  onColumns: (n: number) => void;
  onClose: () => void;
};

/** Filter, Sort and Display in one sheet over the Library, as in Mihon and Komikku (mock 11). */
export function LibraryFilterSheet({ filters, sort, direction, columns, onFilters, languages, selectedLanguages, onLanguages, onSort, onDirection, onColumns, onClose }: LibraryFilterSheetProps) {
  const [tab, setTab] = useState<Tab>('Filter');
  return (
    <Sheet title="Filter and sort" onClose={onClose}>
      <div className="seg" role="tablist" aria-label="Library options">
        {(['Filter', 'Sort', 'Display'] as Tab[]).map((name) => (
          <button key={name} type="button" role="tab" aria-selected={tab === name} className={tab === name ? 'on' : undefined} onClick={() => setTab(name)}>
            {name}
          </button>
        ))}
      </div>

      {tab === 'Filter' ? (
        <ul className="list">
          {FILTERS.map(({ key, label }) => (
            <li key={key} className="row">
              <label className="grow t" htmlFor={`f-${key}`}>
                {label}
              </label>
              <input
                id={`f-${key}`}
                type="checkbox"
                className="switch"
                checked={filters[key] === true}
                onChange={(e) => {
                  const next = { ...filters };
                  if (e.target.checked) next[key] = true;
                  else delete next[key];
                  onFilters(next);
                }}
              />
            </li>
          ))}
        </ul>
      ) : null}

      {tab === 'Filter' && languages.length > 1 ? (
        <>
          <h3 className="sh">Language</h3>
          <ul className="list" role="group" aria-label="Language">
            {languages.map((code) => (
              <li key={code} className="row">
                <label className="grow t" htmlFor={`l-${code}`}>
                  {languageName(code)}
                </label>
                <input
                  id={`l-${code}`}
                  type="checkbox"
                  className="switch"
                  checked={selectedLanguages.includes(code)}
                  onChange={(e) => onLanguages(e.target.checked ? [...selectedLanguages, code].sort() : selectedLanguages.filter((c) => c !== code))}
                />
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {tab === 'Sort' ? (
        <>
          <ul className="list" role="radiogroup" aria-label="Sort by">
            {SORTS.map(({ key, label }) => (
              <li key={key} className="row">
                <label className="grow t" htmlFor={`s-${key}`}>
                  {label}
                </label>
                <input id={`s-${key}`} type="radio" name="sort" checked={sort === key} onChange={() => onSort(key)} />
              </li>
            ))}
          </ul>
          <div className="seg" role="group" aria-label="Direction">
            {(['asc', 'desc'] as const).map((d) => (
              <button key={d} type="button" aria-pressed={direction === d} className={direction === d ? 'on' : undefined} onClick={() => onDirection(d)}>
                {d === 'asc' ? 'Ascending' : 'Descending'}
              </button>
            ))}
          </div>
        </>
      ) : null}

      {tab === 'Display' ? (
        <ul className="list" role="radiogroup" aria-label="Columns">
          {COLUMNS.map((n) => (
            <li key={n} className="row">
              <label className="grow t" htmlFor={`c-${n}`}>{`${n} columns`}</label>
              <input id={`c-${n}`} type="radio" name="columns" checked={columns === n} onChange={() => onColumns(n)} />
            </li>
          ))}
        </ul>
      ) : null}

      <div className="btns">
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Sheet>
  );
}
