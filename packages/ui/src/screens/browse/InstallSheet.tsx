import { Database, Globe, Wifi, Cookie, ShieldCheck, type LucideIcon } from 'lucide-react';
import type { InstallPlan } from '@ostrel/core';
import type { Permission } from '@ostrel/shared';
import { ContentTypeChip, ContentWarningChip } from '../../components/Chip';
import { Sheet } from '../../components/Sheet';
import { groupHex, languageTag } from '../../lib/format';
import { PERMISSION_TEXT } from './permissions';

const ICONS: Record<Permission, LucideIcon> = { net: Wifi, storage: Database, cookies: Cookie, captcha: ShieldCheck };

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
  return (
    <Sheet title={`Install ${plan.name}`} subtitle={`${langs} · version ${plan.version} · signed by the pinned repository key`} onClose={installing ? undefined : onCancel}>
      <div className="sheet__section">Content warning</div>
      <div className="sheet__chips">
        <ContentWarningChip warning={plan.contentWarning} />
        <ContentTypeChip type={plan.contentType} />
      </div>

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

      {error ? (
        <div className="note note--err" role="alert">
          <span>{error}</span>
        </div>
      ) : null}
      <div className="btns">
        <button type="button" className="btn" onClick={onCancel} disabled={installing}>
          Cancel
        </button>
        <button type="button" className="btn btn--primary" onClick={onInstall} disabled={installing}>
          {installing ? 'Installing…' : 'Install'}
        </button>
      </div>
    </Sheet>
  );
}
