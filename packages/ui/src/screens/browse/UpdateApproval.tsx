import { Cookie, Globe, Plus, ShieldCheck, Database, Wifi, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import type { UpdatePlan } from '@ostrel/core';
import type { ContentWarning, Permission } from '@ostrel/shared';
import { Chip } from '../../components/Chip';
import { Sheet } from '../../components/Sheet';
import { PERMISSION_TEXT } from './permissions';

const ICONS: Record<Permission, LucideIcon> = { net: Wifi, storage: Database, cookies: Cookie, captcha: ShieldCheck };
const WARNING_LABEL: Record<ContentWarning, string> = { safe: 'Safe', mixed: 'Mixed', nsfw: 'NSFW' };

export type UpdateApprovalProps = {
  plan: UpdatePlan;
  applying: boolean;
  error?: string | null;
  onApprove: () => void;
  onCancel: () => void;
};

/**
 * Updates that add domains or permissions, change the content warning or the key never apply silently
 * (mock 09). A changed repository key blocks the update completely.
 */
export function UpdateApproval({ plan, applying, error, onApprove, onCancel }: UpdateApprovalProps) {
  const needsApproval = plan.requiresReapproval;
  // Forgotten whenever the sheet closes: the sheet is unmounted then, so each opening asks again.
  const [acknowledged, setAcknowledged] = useState(false);
  const title = needsApproval ? 'Update needs your approval' : `Update ${plan.name}`;
  return (
    <Sheet title={title} subtitle={`${plan.name} · version ${plan.fromVersion} to ${plan.toVersion}`} onClose={applying ? undefined : onCancel}>
      {plan.keyChanged ? (
        <div className="note note--err" role="alert">
          <span>
            <strong>The signing key changed.</strong> This repository now serves a different key than the one you pinned, so this update cannot be applied. Remove the repository and add it again if you trust it.
          </span>
        </div>
      ) : (
        <>
          {needsApproval ? (
            <div className="note note--warn" role="note">
              <span>This version asks for more access than the one you approved.</span>
            </div>
          ) : (
            <p className="help">This version asks for nothing new.</p>
          )}
          <ul className="list">
            {plan.addedDomains.map((domain) => (
              <li key={`d-${domain}`} className="row">
                <Plus size={20} strokeWidth={1.5} aria-hidden="true" />
                <span className="grow">
                  <code className="mono t">{domain}</code>
                  <span className="s">New domain</span>
                </span>
                <Chip tone="sun">Added</Chip>
              </li>
            ))}
            {plan.addedPermissions.map((p) => {
              const Icon = ICONS[p];
              return (
                <li key={`p-${p}`} className="row">
                  <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
                  <span className="grow">
                    <span className="t">{PERMISSION_TEXT[p].label}</span>
                    <span className="s">New permission</span>
                  </span>
                  <Chip tone="sun">Added</Chip>
                </li>
              );
            })}
            {plan.contentWarning ? (
              <li className="row">
                <Globe size={20} strokeWidth={1.5} aria-hidden="true" />
                <span className="grow">
                  <span className="t">
                    Content warning: {WARNING_LABEL[plan.contentWarning.from]} to {WARNING_LABEL[plan.contentWarning.to]}
                  </span>
                </span>
                <Chip tone="sun">Changed</Chip>
              </li>
            ) : null}
          </ul>
          {needsApproval ? (
            <label className="check" htmlFor="approve-widening">
              <input id="approve-widening" type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} disabled={applying} />
              <span>I have read this and approve what was added</span>
            </label>
          ) : null}
        </>
      )}
      {error ? (
        <div className="note note--err" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="btns">
        <button type="button" className="btn" onClick={onCancel} disabled={applying}>
          {plan.keyChanged ? 'Close' : 'Not now'}
        </button>
        {plan.keyChanged ? null : (
          <button type="button" className="btn btn--primary" onClick={onApprove} disabled={applying || (needsApproval && !acknowledged)}>
            {applying ? 'Updating…' : needsApproval ? 'Approve and update' : 'Update'}
          </button>
        )}
      </div>
    </Sheet>
  );
}
