import { Compass, Languages, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Chip, ContentTypeChip, ContentWarningChip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { languageName, languageTag } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { LanguageFilterSheet } from './LanguageFilterSheet';
import { RemoveSource } from './RemoveSource';
import { SourceRow } from './SourceRow';
import { UpdateApproval } from './UpdateApproval';
import { useApplyUpdate, usePkgRows, useSourceEntries, useSourceLanguages, useSourceUpdates, useUpdatePlan } from './queries';

/** Browse > Sources (mocks 02 and 09): the sources that are installed, and the updates waiting for approval. */
export function SourcesList() {
  const entries = useSourceEntries();
  const updates = useSourceUpdates(); // a failing check never hides the list
  const pkgs = usePkgRows(); // which repository a source came from, for a blocked source
  const [target, setTarget] = useState<number | null>(null);
  const plan = useUpdatePlan(target);
  const apply = useApplyUpdate();
  const languages = useSourceLanguages();
  const [languagesOpen, setLanguagesOpen] = useState(false);
  const [removing, setRemoving] = useState<number | null>(null);

  if (entries.isError) return <InlineError message={describeError(entries.error)} onRetry={() => void entries.refetch()} />;
  if (!entries.data) return null;
  if (entries.data.length === 0) {
    return (
      <EmptyState Icon={Compass} title="No sources installed" text="Install sources from a repository you have added.">
        <Link to={browseRoutes.repositories} className="btn btn--primary btn--block">
          Go to repositories
        </Link>
      </EmptyState>
    );
  }

  const byLang = new Map<string, typeof entries.data>();
  for (const s of entries.data) byLang.set(s.lang, [...(byLang.get(s.lang) ?? []), s]);
  const allGroups = [...byLang.entries()].sort(([a], [b]) => languageName(a).localeCompare(languageName(b)));
  const picked = Array.isArray(languages.value) ? languages.value : null; // until it is read (or if it is not a list), everything shows
  const groups = picked === null ? allGroups : allGroups.filter(([lang]) => picked.includes(lang));
  // Nothing to filter when every source is in one language.
  const filterable = allGroups.length > 1 || picked !== null;
  const summary = picked === null ? 'All' : picked.length === 0 ? 'None' : allGroups.filter(([l]) => picked.includes(l)).map(([l]) => languageName(l)).join(', ');
  const updateFor = (pkgRowId: number) => updates.data?.find((u) => u.pkgRowId === pkgRowId);
  const close = () => {
    apply.reset();
    setTarget(null);
  };
  return (
    <PullToRefresh onRefresh={() => Promise.all([entries.refetch(), updates.refetch()])}>
      {plan.isError ? <InlineError message={describeError(plan.error)} /> : null}
      {filterable ? (
        <div className="filter-bar">
          <button type="button" className="chip-btn" aria-label={`Languages: ${summary}`} aria-haspopup="dialog" onClick={() => setLanguagesOpen(true)}>
            <Languages size={16} strokeWidth={1.5} aria-hidden="true" />
            <span>Languages: {summary}</span>
          </button>
        </div>
      ) : null}
      {groups.length === 0 ? (
        <EmptyState Icon={Compass} title="No sources in the languages you picked" text="Pick other languages, or show all of them.">
          <button type="button" className="btn btn--primary btn--block" onClick={() => languages.set(null)}>
            Show all languages
          </button>
        </EmptyState>
      ) : null}
      {groups.map(([lang, sources]) => (
        <section key={lang} aria-labelledby={`lang-${lang}`}>
          <h2 className="sh" id={`lang-${lang}`}>
            {languageName(lang)}
          </h2>
          <ul className="list">
        {sources.map((source) => {
          const update = updateFor(source.pkgRowId);
          const blocked = source.blocked === 'key-changed';
          const repoId = pkgs.data?.find((p) => p.id === source.pkgRowId)?.repoId ?? null;
          return (
            <SourceRow
              key={source.id}
              name={source.name}
              {...(source.enabled && !blocked ? { to: browseRoutes.source(source.id, 'popular') } : {})}
              subtitle={
                <>
                  <span>{languageTag(source.lang)}</span>
                  {blocked ? <span>Signing key changed</span> : null}
                </>
              }
              chips={
                <>
                  <ContentWarningChip warning={source.contentWarning} />
                  <ContentTypeChip type={source.contentType} />
                  {source.backend === 'jvm' ? <Chip tone="brand">Android extension</Chip> : null}
                  {blocked ? <Chip tone="rust">Key changed</Chip> : null}
                  {source.enabled ? null : <Chip tone="ink">Disabled</Chip>}
                  {update ? <Chip tone="grid">{`v${update.from} → v${update.to}`}</Chip> : null}
                </>
              }
              action={
                <>
                  {blocked && repoId !== null ? (
                    <Link to={browseRoutes.repo(repoId)} className="btn btn--sm btn--touch" aria-label={`Review repository of ${source.name}`}>
                      Review
                    </Link>
                  ) : null}
                  {source.enabled && !blocked ? (
                    <>
                      <Link to={browseRoutes.source(source.id, 'latest')} className="btn btn--sm btn--touch" aria-label={`Latest of ${source.name}`}>
                        Latest
                      </Link>
                      <Link to={browseRoutes.source(source.id, 'popular')} className="btn btn--primary btn--sm btn--touch" aria-label={`Popular of ${source.name}`}>
                        Popular
                      </Link>
                    </>
                  ) : null}
                  <button type="button" className="icon-btn" aria-label={`Remove ${source.name}`} aria-haspopup="dialog" onClick={() => setRemoving(source.id)}>
                    <Trash2 size={20} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                  {update ? (
                    <button type="button" className="btn btn--primary btn--sm btn--touch" aria-label={`Review update of ${source.name}`} onClick={() => setTarget(source.pkgRowId)}>
                      Review
                    </button>
                  ) : null}
                </>
              }
            />
          );
        })}
          </ul>
        </section>
      ))}
      {(() => {
        const target = entries.data.find((s) => s.id === removing);
        return target ? <RemoveSource source={target} siblings={entries.data.filter((s) => s.pkgRowId === target.pkgRowId)} onClose={() => setRemoving(null)} /> : null;
      })()}
      {languagesOpen ? (
        <LanguageFilterSheet options={allGroups.map(([lang, list]) => ({ lang, count: list.length }))} selected={picked} onChange={(next) => languages.set(next)} onClose={() => setLanguagesOpen(false)} />
      ) : null}
      {plan.data ? (
        <UpdateApproval
          plan={plan.data}
          applying={apply.isPending}
          error={apply.isError ? describeError(apply.error) : null}
          onCancel={close}
          onApprove={() => apply.mutate(plan.data, { onSuccess: close })}
        />
      ) : null}
    </PullToRefresh>
  );
}
