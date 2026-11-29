import { Info } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { RepoPreview as Preview } from '@ostrel/core';
import type { RepoKind } from '@ostrel/shared';
import { useLocation, useNavigate } from 'react-router';
import { BusyButton } from '../../components/BusyButton';
import { ScreenBar } from '../../components/ScreenBar';
import { looksLikeHttpsUrl } from '../../lib/format';
import { browseRoutes } from '../../routes';
import { describeError } from './errors';
import { useAddRepo, usePreviewRepo } from './queries';
import { RepoPreview } from './RepoPreview';

/**
 * Add repository (mock 04): an empty field with no placeholder, no suggestions and no example, https only.
 * Preview fetches and shows the repository but writes nothing; the repository is only stored after consent.
 */
export function AddRepository() {
  const navigate = useNavigate();
  // Only a restored backup hands an address over (its own user's data); the default screen is always empty.
  const handed = (useLocation().state as { url?: unknown } | null)?.url;
  const [url, setUrl] = useState(typeof handed === 'string' ? handed : '');
  const [kind, setKind] = useState<RepoKind>('catalog');
  const [previewed, setPreviewed] = useState<{ url: string; kind: RepoKind; preview: Preview } | null>(null);
  const previewRepo = usePreviewRepo();
  const addRepo = useAddRepo();
  const valid = looksLikeHttpsUrl(url);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid || previewRepo.isPending) return;
    const trimmed = url.trim();
    previewRepo.mutate({ url: trimmed, kind }, { onSuccess: (preview) => setPreviewed({ url: trimmed, kind, preview }) });
  };

  if (previewed) {
    return (
      <RepoPreview
        preview={previewed.preview}
        adding={addRepo.isPending}
        error={addRepo.isError ? describeError(addRepo.error) : null}
        onBack={() => {
          addRepo.reset();
          setPreviewed(null);
        }}
        onAdd={() => addRepo.mutate({ url: previewed.url, kind: previewed.kind }, { onSuccess: (repo) => navigate(browseRoutes.repo(repo.id), { replace: true }) })}
      />
    );
  }

  return (
    <main className="screen">
      <ScreenBar title="Add repository" back={{ to: browseRoutes.repositories, label: 'Cancel' }} />
      <form onSubmit={submit}>
        <div className="sh" id="repo-kind-label">
          Repository type
        </div>
        <div role="radiogroup" aria-labelledby="repo-kind-label">
          <label className="check">
            <input type="radio" name="repo-kind" checked={kind === 'catalog'} onChange={() => setKind('catalog')} />
            <span>Signed catalog</span>
          </label>
          <label className="check">
            <input type="radio" name="repo-kind" checked={kind === 'apk'} onChange={() => setKind('apk')} />
            <span>Android extensions</span>
          </label>
        </div>
        {kind === 'apk' ? <p className="help">Android extensions run as code on this device, outside the sandbox that signed catalog sources use.</p> : null}
        <label className="sh" htmlFor="repo-url">
          Index URL
        </label>
        <input
          id="repo-url"
          className="field"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p className="help">Paste the address of a repository index. Only https addresses are accepted.</p>
        {kind === 'apk' ? <p className="help">Paste the repository address, usually ending in index.min.json</p> : null}
        <div className="note note--info">
          <Info size={18} strokeWidth={1.5} aria-hidden="true" />
          <span>The app fetches the index so you can see what is in it. Nothing is added or installed until you confirm.</span>
        </div>
        {previewRepo.isError ? (
          <div className="note note--err" role="alert">
            <span>{describeError(previewRepo.error)}</span>
          </div>
        ) : null}
        <div className="pad">
          <BusyButton type="submit" className="btn btn--primary btn--block" pending={previewRepo.isPending} disabled={!valid}>
            {previewRepo.isPending ? 'Checking…' : 'Preview'}
          </BusyButton>
        </div>
      </form>
    </main>
  );
}
