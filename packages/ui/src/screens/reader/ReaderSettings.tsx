import type { ReaderDefaults, ReadingMode } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';

const MODES: { mode: ReadingMode; label: string }[] = [
  { mode: 'paged-ltr', label: 'Left to right' },
  { mode: 'paged-rtl', label: 'Right to left' },
  { mode: 'vertical', label: 'Vertical' },
  { mode: 'webtoon', label: 'Webtoon' },
];

type Toggle = { key: 'showPageNumber' | 'keepAwake' | 'cropBorders'; label: string; hint?: string };
const TOGGLES: Toggle[] = [
  { key: 'showPageNumber', label: 'Show page number' },
  { key: 'keepAwake', label: 'Keep screen on' },
  { key: 'cropBorders', label: 'Crop borders', hint: 'Saved, but it has no effect yet.' },
];

/** The reader's settings sheet (mock 21). The mode is remembered for this series; the toggles are for every series. */
export function ReaderSettings({ mode, defaults, onMode, onToggle, onClose }: { mode: ReadingMode; defaults: ReaderDefaults; onMode: (m: ReadingMode) => void; onToggle: (key: Toggle['key'], value: boolean) => void; onClose: () => void }) {
  return (
    <Sheet title="Reader" onClose={onClose}>
      <h3 className="sh">Reading mode</h3>
      <div className="seg seg--wrap" role="group" aria-label="Reading mode">
        {MODES.map((m) => (
          <button key={m.mode} type="button" aria-pressed={mode === m.mode} className="seg__btn" onClick={() => onMode(m.mode)}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="help">Remembered for this series.</p>
      <h3 className="sh">Tap zones</h3>
      <div className="row">
        <div className="grow">
          <div className="t">Edges</div>
          <div className="s">Left and right turn the page, the middle shows the controls</div>
        </div>
      </div>
      <h3 className="sh">Display</h3>
      <ul className="settings-list">
        {TOGGLES.map((t) => (
          <li key={t.key} className="row">
            <label className="grow">
              <span className="t">{t.label}</span>
              {t.hint ? <span className="s">{t.hint}</span> : null}
              <input type="checkbox" role="switch" className="switch" checked={defaults[t.key]} onChange={(e) => onToggle(t.key, e.target.checked)} aria-label={t.label} />
            </label>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
