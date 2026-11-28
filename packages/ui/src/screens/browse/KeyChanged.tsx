import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import type { Repo } from '@ostrel/core';
import { Sheet } from '../../components/Sheet';
import { formatDate, groupHex } from '../../lib/format';

export type KeyChangedProps = { repo: Repo; removing: boolean; onRemove: () => void; onKeep: () => void };

/**
 * Komikku's signing-key protection (mock 08): the saved repository is not updated, its sources are hidden,
 * and the user must remove and re-add it to trust the new key. No source list is ever rendered here.
 */
export function KeyChanged({ repo, removing, onRemove, onKeep }: KeyChangedProps) {
  const [confirming, setConfirming] = useState(false);
  return (
    <section className="key-changed">
      <h1 className="large-title">{repo.name}</h1>
      <div className="note note--err" role="alert">
        <ShieldAlert size={18} strokeWidth={1.5} aria-hidden="true" />
        <span>
          <strong>The signing key changed.</strong> This address now serves a different repository than the one you added. Its sources are hidden.
        </span>
      </div>
      <ul className="list">
        <li className="kv">
          <span>Pinned key</span>
          <span className="mono">{groupHex(repo.signingKey.slice(0, 16))} …</span>
        </li>
        <li className="kv">
          <span>Pinned on</span>
          <span>{formatDate(repo.addedAt)}</span>
        </li>
      </ul>
      <p className="help">If you trust the new repository, remove this one and add it again. You will see the notice and confirm again.</p>
      <div className="btns btns--stack">
        <button type="button" className="btn btn--danger" onClick={() => setConfirming(true)} disabled={removing}>
          Remove repository
        </button>
        <button type="button" className="btn" onClick={onKeep}>
          Keep hidden
        </button>
      </div>
      {confirming ? (
        <Sheet title="Remove this repository?" subtitle="Its installed sources are disabled. Your library is kept." onClose={() => setConfirming(false)}>
          <div className="btns">
            <button type="button" className="btn" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn--danger"
              onClick={() => {
                setConfirming(false);
                onRemove();
              }}
            >
              Remove
            </button>
          </div>
        </Sheet>
      ) : null}
    </section>
  );
}
