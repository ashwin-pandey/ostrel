import { Compass } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Chip, ContentTypeChip, ContentWarningChip } from '../../components/Chip';
import { EmptyState } from '../../components/EmptyState';
import { InlineError } from '../../components/InlineError';
import { PullToRefresh } from '../../components/PullToRefresh';
import { languageName, languageTag } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { SourceRow } from './SourceRow';
import { UpdateApproval } from './UpdateApproval';
import { useApplyUpdate, usePkgRows, useSourceEntries, useSourceUpdates, useUpdatePlan } from './queries';

/** Browse > Sources (mocks 02 and 09): the sources that are installed, and the updates waiting for approval. */
export function SourcesList() {
  const entries = useSourceEntries();
  const updates = useSourceUpdates(); // a failing check never hides the list
  const pkgs = usePkgRows(); // which repository a source came from, for a blocked source
  const [target, setTarget] = useState<number | null>(null);
  const plan = useUpdatePlan(target);
  const apply = useApplyUpdate();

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
  const groups = [...byLang.entries()].sort(([a], [b]) => languageName(a).localeCompare(languageName(b)));
  const updateFor = (pkgRowId: number) => updates.data?.find((u) => u.pkgRowId === pkgRowId);
  const close = () => {
    apply.reset();
    setTarget(null);
  };
  return (
    <PullToRefresh onRefresh={() => Promise.all([entries.refetch(), updates.refetch()])}>
      {plan.isError ? <InlineError message={describeError(plan.error)} /> : null}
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
