import { useState } from 'react';
import type { ReaderDefaults, ReadingMode } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';

const MODES: { mode: ReadingMode; label: string }[] = [
  { mode: 'paged-ltr', label: 'Left to right' },
  { mode: 'paged-rtl', label: 'Right to left' },
  { mode: 'vertical', label: 'Vertical' },
  { mode: 'webtoon', label: 'Webtoon' },
];

type Toggle = { key: 'showPageNumber' | 'keepAwake' | 'cropBorders' | 'doubleTapZoom'; label: string; hint?: string };
const TOGGLES: Toggle[] = [
  { key: 'showPageNumber', label: 'Show page number' },
  { key: 'keepAwake', label: 'Keep screen on' },
  { key: 'cropBorders', label: 'Crop borders', hint: 'Cuts blank margins off each page' },
  { key: 'doubleTapZoom', label: 'Zoom with double tap', hint: 'Two quick taps zoom a page; single taps then wait a moment' },
];

type Props = {
  mode: ReadingMode;
  /** This series has a mode of its own, which beats the default. */
  ownMode: boolean;
  defaults: ReaderDefaults;
  /** `forAll` is the state of "Use for all series": the default for every series, or only this series. */
  onMode: (m: ReadingMode, forAll: boolean) => void;
  onUseDefault: () => void;
  onToggle: (key: Toggle['key'], value: boolean) => void;
  onClose: () => void;
};

/**
 * The reader's settings sheet (mock 21). A picked mode is the default for every series, unless "Use for all series" is
 * turned off for this pick; that switch is on every time the sheet opens and is remembered nowhere. The toggles are
 * for every series.
 */
export function ReaderSettings({ mode, ownMode, defaults, onMode, onUseDefault, onToggle, onClose }: Props) {
  const [forAll, setForAll] = useState(true);
  return (
    <Sheet title="Reader" onClose={onClose}>
      <h3 className="sh">Reading mode</h3>
      <div className="seg seg--wrap" role="group" aria-label="Reading mode">
        {MODES.map((m) => (
          <button key={m.mode} type="button" aria-pressed={mode === m.mode} className="seg__btn" onClick={() => onMode(m.mode, forAll)}>
            {m.label}
          </button>
        ))}
      </div>
      <label className="row">
        <span className="grow t">Use for all series</span>
        <input type="checkbox" role="switch" className="switch" checked={forAll} onChange={(e) => setForAll(e.target.checked)} aria-label="Use for all series" />
      </label>
      <p className="help">{forAll ? 'Applies to all series.' : 'Only this series.'}</p>
      {ownMode ? (
        <div className="note note--info" role="note">
          <span>This series uses its own mode</span>
          <button type="button" className="link-btn" onClick={onUseDefault}>
            Use the default
          </button>
        </div>
      ) : null}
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
