import { Sheet } from '../../components/Sheet';
import { SORT_LABEL, type ChapterSort } from './chapter-sort';

/** Which order the chapter list is in (the sheet of the Sort button in the list header). */
export function ChapterSortSheet({ options, value, onChange, onClose }: { options: ChapterSort[]; value: ChapterSort; onChange: (sort: ChapterSort) => void; onClose: () => void }) {
  return (
    <Sheet title="Sort chapters" onClose={onClose}>
      <ul className="list" role="radiogroup" aria-label="Order">
        {options.map((sort) => (
          <li key={sort} className="row">
            <label className="grow t" htmlFor={`sort-${sort}`}>
              {SORT_LABEL[sort]}
            </label>
            <input id={`sort-${sort}`} type="radio" name="chapter-sort" checked={value === sort} onChange={() => onChange(sort)} />
          </li>
        ))}
      </ul>
      <div className="btns">
        <button type="button" className="btn btn--primary" onClick={onClose}>
          Done
        </button>
      </div>
    </Sheet>
  );
}
