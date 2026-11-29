import { TriangleAlert } from 'lucide-react';
import { useId, useState } from 'react';
import type { RepoPreview as Preview } from '@ostrel/core';
import { Chip } from '../../components/Chip';
import { ScreenBar } from '../../components/ScreenBar';
import { groupHex } from '../../lib/format';

export type RepoPreviewProps = { preview: Preview; adding: boolean; error?: string | null; onAdd: () => void; onBack: () => void };

/**
 * Repository preview and consent (mock 05). The notice is core's exact text. Add stays disabled until the
 * box is ticked, and the ticked state lives only in this component: leaving the preview forgets it.
 */
export function RepoPreview({ preview, adding, error, onAdd, onBack }: RepoPreviewProps) {
  const [understood, setUnderstood] = useState(false);
  const [understoodUnsandboxed, setUnderstoodUnsandboxed] = useState(false);
  const checkId = useId();
  const secondCheckId = useId();
  const apk = preview.kind === 'apk';
  // An Android repository is never added without the second notice: if core did not supply its text, there is nothing to consent to.
  const secondNotice = apk ? (preview.unsandboxedNoticeText ?? null) : null;
  const missingSecondNotice = apk && !secondNotice;
  const canAdd = understood && !adding && (!apk || (understoodUnsandboxed && !missingSecondNotice));
  const { mixed, nsfw } = preview.warningCounts;
  return (
    <main className="screen">
      <ScreenBar title="Preview repository" back={{ onClick: onBack, label: 'Back' }} />
      <div className="card">
        <h2>{preview.name}</h2>
        <div className="mono">{preview.host}</div>
        <div className="chips">
          <Chip tone="brand">{preview.sourceCount === 1 ? '1 source' : `${preview.sourceCount} sources`}</Chip>
          {mixed > 0 ? <Chip tone="sun">{`${mixed} mixed`}</Chip> : null}
          {nsfw > 0 ? <Chip tone="rust">{`${nsfw} NSFW`}</Chip> : null}
        </div>
        {apk ? (
          <>
            <div className="s">Index key fingerprint</div>
            <div className="mono" aria-label="Index key fingerprint">
              {preview.signingKey ? groupHex(preview.signingKey) : 'This index has no key'}
            </div>
            <p className="help">Each extension is checked against its own signer certificate when you install it.</p>
          </>
        ) : (
          <>
            <div className="s">Signing key fingerprint (will be pinned)</div>
            <div className="mono" aria-label="Signing key fingerprint">
              {groupHex(preview.signingKey)}
            </div>
          </>
        )}
      </div>

      {preview.redirected ? (
        <div className="note note--warn" role="note" aria-label="Address changed">
          <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>
            You typed {preview.requestedHost}, but the repository is served from {preview.host}. Check that this is the one you meant.
          </span>
        </div>
      ) : null}

      <div className="note note--warn">
        <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
        <p>{preview.noticeText}</p>
      </div>

      <label className="check" htmlFor={checkId}>
        <input id={checkId} type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
        <span>I understand</span>
      </label>

      {apk ? (
        secondNotice ? (
          <>
            <div className="note note--warn">
              <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
              <p>{secondNotice}</p>
            </div>
            <label className="check" htmlFor={secondCheckId}>
              <input id={secondCheckId} type="checkbox" checked={understoodUnsandboxed} onChange={(e) => setUnderstoodUnsandboxed(e.target.checked)} />
              <span>I understand this code is not sandboxed</span>
            </label>
          </>
        ) : (
          <div className="note note--err" role="alert">
            <span>The repository did not provide the second notice, so it cannot be added.</span>
          </div>
        )
      ) : null}

      {error ? (
        <div className="note note--err" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="pad">
        <button type="button" className="btn btn--primary btn--block" disabled={!canAdd} onClick={onAdd}>
          {adding ? 'Adding…' : 'Add repository'}
        </button>
      </div>
    </main>
  );
}
