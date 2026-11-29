import { Database, Globe, Wifi, Cookie, ShieldCheck, TriangleAlert, type LucideIcon } from 'lucide-react';
import { useId, useState } from 'react';
import type { InstallPlan } from '@ostrel/core';
import type { Permission } from '@ostrel/shared';
import { Chip, ContentTypeChip, ContentWarningChip } from '../../components/Chip';
import { Sheet } from '../../components/Sheet';
import { groupHex, languageTag } from '../../lib/format';
import { PERMISSION_TEXT } from './permissions';

const ICONS: Record<Permission, LucideIcon> = { net: Wifi, storage: Database, cookies: Cookie, captcha: ShieldCheck };

/** Shown on the install sheet of an Android extension (the second consent notice; proposed wording, to be confirmed). */
const UNSANDBOXED_NOTICE =
  'This extension runs as Android code on this device, outside the sandbox that JavaScript sources use, and it can use the network. Extensions are written by third parties and Ostrel cannot limit what one does with that access.';

export type InstallSheetProps = {
  plan: InstallPlan;
  installing: boolean;
  error?: string | null;
  onInstall: () => void;
  onCancel: () => void;
};

/** Shows exactly what the source can reach before anything is trusted (mock 07). Install is one explicit tap. */
export function InstallSheet({ plan, installing, error, onInstall, onCancel }: InstallSheetProps) {
  const langs = [...new Set(plan.sources.map((s) => languageTag(s.lang)))].join(', ');
  const jvm = plan.backend === 'jvm';
  const [understood, setUnderstood] = useState(false);
  const checkId = useId();
  // An Android extension is identified by its signer certificate and APK hash: without both there is nothing to pin.
  const missingIdentity = jvm && (!plan.signerSha256 || !plan.apkSha256);
  const canInstall = !installing && (!jvm || (understood && !missingIdentity));
  return (
    <Sheet title={`Install ${plan.name}`} subtitle={jvm ? `${langs} · version ${plan.version}` : `${langs} · version ${plan.version} · signed by the pinned repository key`} onClose={installing ? undefined : onCancel}>
      <div className="sheet__section">Content warning</div>
      <div className="sheet__chips">
        <ContentWarningChip warning={plan.contentWarning} />
        <ContentTypeChip type={plan.contentType} />
        {jvm ? <Chip tone="brand">Android extension</Chip> : null}
      </div>

      {jvm ? (
        <>
          <div className="note note--warn">
            <TriangleAlert size={18} strokeWidth={1.5} aria-hidden="true" />
            <p>{UNSANDBOXED_NOTICE}</p>
          </div>

          <div className="sheet__section">Network access</div>
          <p className="help">It is not limited to a list of sites: it can contact any public website.</p>

          <div className="sheet__section">Android permissions it declares</div>
          {plan.androidPermissions && plan.androidPermissions.length > 0 ? (
            <ul className="list">
              {plan.androidPermissions.map((p) => (
                <li key={p} className="row">
                  <code className="mono">{p}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p className="help">It declares none.</p>
          )}
          <p className="help">These are shown for information. Ostrel grants none of them.</p>

          <div className="sheet__section">Signer certificate fingerprint</div>
          <div className="mono sheet__hash" aria-label="Signer certificate fingerprint">
            {plan.signerSha256 ? groupHex(plan.signerSha256) : 'Not available'}
          </div>
          <div className="sheet__section">APK hash</div>
          <div className="mono sheet__hash" aria-label="APK hash">
            {plan.apkSha256 ? groupHex(plan.apkSha256) : 'Not available'}
          </div>
          {missingIdentity ? (
            <div className="note note--err" role="alert">
              <span>This package did not provide its signer certificate and hash, so it cannot be installed.</span>
            </div>
          ) : null}
          <label className="check" htmlFor={checkId}>
            <input id={checkId} type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
            <span>I understand this code is not sandboxed</span>
          </label>
        </>
      ) : (
        <>
          <div className="sheet__section">It can contact</div>
          <ul className="list">
            {plan.domains.map((domain) => (
              <li key={domain} className="row">
                <Globe size={20} strokeWidth={1.5} aria-hidden="true" />
                <code className="mono">{domain}</code>
              </li>
            ))}
          </ul>
          {plan.extraHost ? <p className="help">The package is downloaded from {plan.extraHost}, not from the repository itself.</p> : null}

          <div className="sheet__section">Permissions</div>
          <ul className="list">
            {plan.permissions.map((p) => {
              const Icon = ICONS[p];
              return (
                <li key={p} className="row">
                  <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
                  <span className="grow">
                    <span className="t">{PERMISSION_TEXT[p].label}</span>
                    <span className="s">{PERMISSION_TEXT[p].detail}</span>
                  </span>
                </li>
              );
            })}
          </ul>

          <div className="sheet__section">Package hash</div>
          <div className="mono sheet__hash" aria-label="Package hash">
            {groupHex(plan.sha256)}
          </div>
        </>
      )}

      {error ? (
        <div className="note note--err" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="btns">
        <button type="button" className="btn" onClick={onCancel} disabled={installing}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" onClick={onInstall} disabled={!canInstall}>
          {installing ? 'Installing…' : 'Install'}
        </button>
      </div>
    </Sheet>
  );
}
