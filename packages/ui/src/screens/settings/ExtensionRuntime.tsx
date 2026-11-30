import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import type { ContactedDomain, HostState } from '@ostrel/core';
import { Loader } from '../../brand/Loader';
import { InlineError } from '../../components/InlineError';
import { Loading } from '../../components/Loading';
import { ScreenBar } from '../../components/ScreenBar';
import { formatDate } from '../../lib/format';
import { usePlatform, type RuntimeInfo } from '../../platform/Platform';
import { moreRoutes } from '../../routes';
import { useCore } from '../../shell/CoreProvider';

const HEAP_MIN = 128;
const HEAP_MAX = 1024;
const HEAP_STEP = 64;

const keys = {
  runtime: ['ext-runtime', 'info'] as const,
  strict: ['ext-runtime', 'strict'] as const,
  heap: ['ext-runtime', 'heap'] as const,
  pkgs: ['ext-runtime', 'pkgs'] as const,
  domains: (pkgRowId: number) => ['ext-runtime', 'domains', pkgRowId] as const,
};

function stateWords(info: RuntimeInfo): string {
  switch (info.state) {
    case 'running':
      return 'Running';
    case 'starting':
      return 'Starting';
    case 'stopped':
      return 'Stopped. It starts by itself when an extension needs it.';
    case 'error':
      return info.detail ? `A problem stopped it: ${info.detail}` : 'A problem stopped it. Close and reopen the app to try again.';
    default:
      return 'Not running';
  }
}

const HOST_WORDS: Record<HostState, string> = {
  allowed: 'Allowed',
  seen: 'Contacted',
  pending: 'Waiting for your decision',
};

/** Settings > Advanced > Android extensions: the Java runtime, its memory limit, strict mode and the sites each extension contacts. */
export function ExtensionRuntime() {
  const platform = usePlatform();
  const runtime = useQuery({ queryKey: keys.runtime, queryFn: () => platform.runtimeInfo(), refetchInterval: 5_000 });
  return (
    <main className="screen">
      <ScreenBar title="Android extensions" back={{ to: moreRoutes.advanced, label: 'Advanced' }} />
      {runtime.isPending ? (
        <Loading label="Loading" />
      ) : !runtime.data || !runtime.data.embedded ? (
        <p className="screen__hint">Android extensions are not available on this phone.</p>
      ) : (
        <>
          <RuntimeCard info={runtime.data} />
          <MemoryLimit />
          <StrictMode />
          <Extensions />
        </>
      )}
    </main>
  );
}

function RuntimeCard({ info }: { info: RuntimeInfo }) {
  return (
    <section aria-label="Java runtime">
      <h2 className="sh">Java runtime</h2>
      <p className="screen__hint">The Java runtime is built into this app. It runs Android extensions on your phone.</p>
      <ul className="list">
        <li className="row">
          <span className="grow">
            <span className="t">Status</span>
            <span className="s">{stateWords(info)}</span>
          </span>
        </li>
        {info.serverVersion ? (
          <li className="row">
            <span className="grow">
              <span className="t">Version</span>
              <span className="s">{info.serverVersion}</span>
            </span>
          </li>
        ) : null}
        {info.footprintMb !== undefined ? (
          <li className="row">
            <span className="grow">
              <span className="t">Memory in use</span>
              <span className="s">{`${info.footprintMb} MB`}</span>
            </span>
          </li>
        ) : null}
        {info.availableMb !== undefined ? (
          <li className="row">
            <span className="grow">
              <span className="t">Memory free on this phone</span>
              <span className="s">{`${info.availableMb} MB`}</span>
            </span>
          </li>
        ) : null}
      </ul>
    </section>
  );
}

function MemoryLimit() {
  const core = useCore();
  const client = useQueryClient();
  const id = useId();
  const saved = useQuery({ queryKey: keys.heap, queryFn: () => core.sources.jvmHeapLimitMb() });
  const [draft, setDraft] = useState<number | null>(null);
  const [restart, setRestart] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  const save = useMutation({
    mutationFn: (mb: number) => core.sources.setJvmHeapLimitMb(mb),
    onSuccess: (r, mb) => {
      client.setQueryData(keys.heap, mb);
      setRestart(r.restartNeeded);
      setDraft(null);
    },
    onError: () => setDraft(null),
  });
  if (saved.isPending) return <Loading label="Loading" size={28} />;
  const value = draft ?? saved.data ?? 512;
  const change = (mb: number) => {
    setDraft(mb);
    if (timer.current) clearTimeout(timer.current);
    // One request when the slider rests, not one for every step it passes.
    timer.current = setTimeout(() => save.mutate(mb), 400);
  };
  return (
    <section aria-label="Memory limit">
      <h2 className="sh">Memory limit</h2>
      <div className="row">
        <span className="grow">
          <label className="t" htmlFor={id}>
            Memory limit for extensions
          </label>
          <span className="s">{`${value} MB`}</span>
          <input id={id} type="range" min={HEAP_MIN} max={HEAP_MAX} step={HEAP_STEP} value={value} onChange={(e) => change(Number(e.target.value))} />
          <span className="s">Between {HEAP_MIN} and {HEAP_MAX} MB. A lower limit leaves more for the rest of the app; a higher one lets heavy extensions run.</span>
        </span>
        {save.isPending ? <Loader size={20} label="Saving" /> : null}
      </div>
      {save.isError ? <InlineError message="Could not change the memory limit. The old limit stays." /> : null}
      {restart ? (
        <div className="note" role="status" aria-label="Restart needed">
          The new limit applies the next time the runtime starts. Close and reopen the app to use it now.
        </div>
      ) : null}
    </section>
  );
}

function StrictMode() {
  const core = useCore();
  const client = useQueryClient();
  const id = useId();
  const strict = useQuery({ queryKey: keys.strict, queryFn: () => core.sources.jvmStrictMode() });
  const set = useMutation({
    mutationFn: (on: boolean) => core.sources.setJvmStrictMode(on),
    onSuccess: (_d, on) => client.setQueryData(keys.strict, on),
  });
  if (strict.isPending) return <Loading label="Loading" size={28} />;
  return (
    <section aria-label="Strict mode">
      <h2 className="sh">Sites</h2>
      <div className="row">
        <span className="grow">
          <span className="t" id={`${id}-t`}>
            Let extensions reach only their own sites
          </span>
          <span className="s">When this is on, Android extensions can only reach their own site and the sites you allow below. Anything else is blocked and listed here for you to decide.</span>
        </span>
        {set.isPending ? <Loader size={20} label="Saving" /> : null}
        <input type="checkbox" className="switch" aria-labelledby={`${id}-t`} checked={strict.data === true} disabled={set.isPending} onChange={(e) => set.mutate(e.target.checked)} />
      </div>
      {set.isError ? <InlineError message="Could not change this setting. Try again." /> : null}
    </section>
  );
}

function Extensions() {
  const core = useCore();
  const pkgs = useQuery({ queryKey: keys.pkgs, queryFn: () => core.sources.list() });
  const names = useQuery({ queryKey: ['ext-runtime', 'names'], queryFn: () => core.sources.listSources() });
  if (pkgs.isPending || names.isPending) return <Loading label="Loading" size={28} />;
  const android = (pkgs.data ?? []).filter((p) => p.backend === 'jvm');
  if (android.length === 0) return <p className="screen__hint">No Android extensions are installed.</p>;
  return (
    <>
      {android.map((p) => {
        const own = (names.data ?? []).filter((s) => s.pkgRowId === p.id).map((s) => s.name);
        return <ExtensionSites key={p.id} pkgRowId={p.id} title={own.length > 0 ? own.join(', ') : p.pkgId} />;
      })}
    </>
  );
}

function ExtensionSites({ pkgRowId, title }: { pkgRowId: number; title: string }) {
  const core = useCore();
  const client = useQueryClient();
  const domains = useQuery({ queryKey: keys.domains(pkgRowId), queryFn: () => core.sources.contactedDomains(pkgRowId) });
  const [failure, setFailure] = useState<string | null>(null);
  const act = useMutation({
    mutationFn: async (a: { host: string; allow: boolean }) => (a.allow ? core.sources.approveHost(pkgRowId, a.host) : core.sources.revokeHost(pkgRowId, a.host)),
    onSuccess: () => {
      setFailure(null);
      return client.invalidateQueries({ queryKey: keys.domains(pkgRowId) });
    },
    onError: (_e, a) => setFailure(a.allow ? 'Could not allow that site. Try again.' : 'Could not take back that site. Try again.'),
  });
  const busy = (host: string) => act.isPending && act.variables?.host === host;
  return (
    <section aria-label={title}>
      <h2 className="sh">{title}</h2>
      {failure ? <InlineError message={failure} /> : null}
      {domains.isPending ? (
        <Loading label="Loading sites" size={28} />
      ) : domains.isError ? (
        <InlineError message="Could not load the sites this extension contacted." onRetry={() => void domains.refetch()} />
      ) : domains.data.length === 0 ? (
        <p className="screen__hint">This extension has not contacted any site yet.</p>
      ) : (
        <ul className="list">
          {domains.data.map((d: ContactedDomain) => (
            <li key={d.host} className="row">
              <span className="grow">
                <span className="t">{d.host}</span>
                <span className="s">{`${HOST_WORDS[d.state]} · ${d.count} ${d.count === 1 ? 'request' : 'requests'} · last ${formatDate(d.lastAt)}`}</span>
              </span>
              {busy(d.host) ? <Loader size={20} label="Saving" /> : null}
              {d.state === 'allowed' ? (
                <button type="button" className="btn btn--sm" disabled={act.isPending} onClick={() => act.mutate({ host: d.host, allow: false })} aria-label={`Take back ${d.host}`}>
                  Take back
                </button>
              ) : (
                <button type="button" className="btn btn--sm" disabled={act.isPending} onClick={() => act.mutate({ host: d.host, allow: true })} aria-label={`Allow ${d.host}`}>
                  Allow
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
