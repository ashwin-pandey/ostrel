import { Sheet } from '../../components/Sheet';
import { languageName } from '../../lib/format';

export type LanguageOption = { lang: string; count: number };

/**
 * Which languages the Sources tab shows. Every language that has an installed source is listed with its count; unticking one
 * hides it. Ticking all of them again, or Select all, means "all", which is stored as null so a language installed later shows up too. Unselect all hides every language.
 */
export function LanguageFilterSheet({ options, selected, onChange, onClose }: { options: LanguageOption[]; selected: string[] | null; onChange: (next: string[] | null) => void; onClose: () => void }) {
  const all = options.map((o) => o.lang);
  const current = selected === null ? all : all.filter((l) => selected.includes(l));
  const toggle = (lang: string) => {
    const next = current.includes(lang) ? current.filter((l) => l !== lang) : all.filter((l) => current.includes(l) || l === lang);
    onChange(next.length === all.length ? null : next);
  };
  return (
    <Sheet title="Languages" subtitle="Show sources in these languages." onClose={onClose}>
      <ul className="pick-list">
        {options.map((o) => (
          <li key={o.lang}>
            <label className="pick-row">
              <input type="checkbox" checked={current.includes(o.lang)} onChange={() => toggle(o.lang)} />
              {languageName(o.lang)} ({o.count})
            </label>
          </li>
        ))}
      </ul>
      <div className="btns">
        <button type="button" className="btn" disabled={current.length === all.length} onClick={() => onChange(null)}>
          Select all
        </button>
        <button type="button" className="btn" disabled={current.length === 0} onClick={() => onChange([])}>
          Unselect all
        </button>
      </div>
      <div className="btns">
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Sheet>
  );
}
