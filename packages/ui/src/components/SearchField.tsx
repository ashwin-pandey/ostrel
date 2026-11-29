import { Search, X } from 'lucide-react';
import { useRef } from 'react';

/**
 * The one search box of the app: a search icon, a visible placeholder that names what is searched, a border, and a clear
 * button while there is text. The input is a `searchbox` named by `label`; the placeholder is the label unless another is given.
 */
export function SearchField({ label, placeholder, value, onChange, autoFocus }: { label: string; placeholder?: string; value: string; onChange: (text: string) => void; autoFocus?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="search-field">
      <Search className="search-field__icon" size={18} strokeWidth={1.75} aria-hidden="true" />
      <input ref={input} type="search" className="search" aria-label={label} placeholder={placeholder ?? label} autoFocus={autoFocus} value={value} onChange={(e) => onChange(e.target.value)} />
      {value !== '' ? (
        <button
          type="button"
          className="search-field__clear"
          aria-label="Clear search"
          onClick={() => {
            onChange('');
            input.current?.focus();
          }}
        >
          <X size={18} strokeWidth={1.75} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
