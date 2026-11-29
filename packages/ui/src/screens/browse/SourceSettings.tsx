import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Settings } from 'lucide-react';
import { useId, useState } from 'react';
import type { SourcePreferences, SettingValue } from '@ostrel/core';
import type { SettingDef } from '@ostrel/shared';
import { useParams } from 'react-router';
import { Loading } from '../../components/Loading';
import { EmptyState } from '../../components/EmptyState';
import { ErrorState } from '../../components/ErrorState';
import { InlineError } from '../../components/InlineError';
import { ScreenBar } from '../../components/ScreenBar';
import { browseRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';
import { useSourceEntries, useSourcePreferences } from './queries';

type Field = Exclude<SettingDef, { type: 'header' }>;

/** The value a control shows: what the source stored, else its own default, else empty. */
function effective(def: Field, values: Record<string, SettingValue>): SettingValue {
  const v = values[def.key];
  if (v !== undefined) return v;
  if (def.type === 'toggle') return def.default ?? false;
  if (def.type === 'multi') return def.default ?? [];
  return def.default ?? '';
}

/**
 * One source's own settings (J8.3): for an Android extension this is its preference screen. Each change is saved at
 * once (text when you leave the field), shown straight away, and put back with a plain message if the source refuses it.
 */
export function SourceSettings() {
  const core = useCore();
  const client = useQueryClient();
  const sourceId = Number(useParams().sourceId);
  const entries = useSourceEntries();
  const name = entries.data?.find((s) => s.id === sourceId)?.name ?? 'Source';
  const prefs = useSourcePreferences(sourceId);
  const [failed, setFailed] = useState<string | null>(null);
  const key = ['source-preferences', sourceId] as const;

  const save = useMutation({
    mutationFn: ({ def, value }: { def: Field; value: SettingValue }) => core.sources.setPreference(sourceId, def.key, value),
    onMutate: async ({ def, value }) => {
      setFailed(null);
      await client.cancelQueries({ queryKey: key });
      const before = client.getQueryData<SourcePreferences>(key);
      if (before) client.setQueryData<SourcePreferences>(key, { ...before, values: { ...before.values, [def.key]: value } });
      return { before };
    },
    onError: (_e, { def }, ctx) => {
      if (ctx?.before) client.setQueryData(key, ctx.before);
      setFailed(def.label);
    },
  });

  return (
    <main className="screen">
      <ScreenBar title={`${name} settings`} back={{ to: browseRoutes.source(sourceId), label: name }} />
      {prefs.isPending ? (
        <Loading label="Loading settings" />
      ) : prefs.isError ? (
        <ErrorState error={prefs.error} onRetry={() => void prefs.refetch()} />
      ) : prefs.data.defs.length === 0 ? (
        <EmptyState Icon={Settings} title="No settings" text="This source has no settings of its own." />
      ) : (
        <>
          {failed ? <InlineError message={`Could not save "${failed}". The setting was left as it was.`} /> : null}
          <ul className="list">
            {prefs.data.defs.map((def, i) =>
              def.type === 'header' ? (
                <li key={`h${i}`} className="sh" role="presentation">
                  {def.label}
                </li>
              ) : (
                <SettingRow key={def.key} def={def} value={effective(def, prefs.data.values)} onSave={(value) => save.mutate({ def, value })} />
              ),
            )}
          </ul>
        </>
      )}
    </main>
  );
}

function SettingRow({ def, value, onSave }: { def: Field; value: SettingValue; onSave: (v: SettingValue) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const head = (
    <span className="grow">
      <span className="t" id={`${id}-t`}>
        {def.label}
      </span>
      {def.summary ? <span className="s">{def.summary}</span> : null}
    </span>
  );

  if (def.type === 'toggle')
    return (
      <li className="row">
        {head}
        <input type="checkbox" className="switch" aria-labelledby={`${id}-t`} checked={value === true} onChange={(e) => onSave(e.target.checked)} />
      </li>
    );

  if (def.type === 'select')
    return (
      <li className="row row--stack">
        {head}
        <select className="field" aria-labelledby={`${id}-t`} value={typeof value === 'string' ? value : ''} onChange={(e) => onSave(e.target.value)}>
          {typeof value === 'string' && !def.options.some((o) => o.value === value) ? <option value={value}>Not set</option> : null}
          {def.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </li>
    );

  if (def.type === 'multi') {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <li className="row row--stack">
        {head}
        <fieldset className="choices" aria-labelledby={`${id}-t`}>
          {def.options.map((o) => (
            <label key={o.value} className="check">
              <input
                type="checkbox"
                checked={chosen.includes(o.value)}
                onChange={(e) => onSave(def.options.map((x) => x.value).filter((v) => (v === o.value ? e.target.checked : chosen.includes(v))))}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </fieldset>
      </li>
    );
  }

  const stored = typeof value === 'string' ? value : '';
  const commit = () => {
    if (draft !== null && draft !== stored) onSave(draft);
    setDraft(null);
  };
  return (
    <li className="row row--stack">
      {head}
      <input
        className="field"
        type={def.secret ? 'password' : 'text'}
        aria-labelledby={`${id}-t`}
        autoComplete="off"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={draft ?? stored}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
    </li>
  );
}
