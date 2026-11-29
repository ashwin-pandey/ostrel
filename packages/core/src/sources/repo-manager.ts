import { NOTICE_TEXT, parseRepoIndex, type ContentWarning, type RepoIndex, type RepoKind } from '@ostrel/shared';
import { NotImplementedError, type RefreshResult, type RepoPreview, type RepoService } from '../core-api';
import type { RepoRow } from '../db/schema';
import type { Repo } from '../model';
import { fetchRepoResource } from '../net/repo-fetch';
import { formatUrl, parseStrictUrl } from '../net/url';
import type { Ports } from '../ports';
import { ConsentRequiredError, RepoExistsError, RepoNotFoundError } from './errors';
import { canRefreshTo } from './signing';

/** How long the index shown by `preview` is remembered, so `add` pins the key the user actually saw. */
export const PREVIEW_TTL_MS = 10 * 60 * 1000;

type Fetched = { index: RepoIndex; bytes: Uint8Array; finalHost: string };

export const toRepo = (r: RepoRow): Repo => ({
  id: r.id,
  url: r.url,
  name: r.name,
  badgeLabel: r.badge_label,
  signingKey: r.signing_key,
  addedAt: r.added_at,
  consentedAt: r.consented_at,
  enabled: r.enabled === 1,
  lastRefreshedAt: r.last_refreshed_at,
  keyChanged: r.key_changed === 1,
  servedSigningKey: r.served_signing_key,
});

const cachePath = (id: number) => `repos/${id}/catalog.json`;

export function createRepoManager(ports: Ports): RepoService {
  const { db, files, clock } = ports;
  const previews = new Map<string, { at: number; fetched: Fetched }>();

  async function fetchIndex(url: ReturnType<typeof parseStrictUrl>): Promise<Fetched> {
    const res = await fetchRepoResource(ports, url, { accept: 'application/json, application/gzip' });
    // parseRepoIndex enforces size, gzip, schema and the signingKey/publicKey fingerprint; it throws RepoIndexError.
    const index = parseRepoIndex(res.body);
    return { index, bytes: res.body, finalHost: res.finalUrl.host };
  }

  const rowByUrl = async (url: string) => (await db.query<RepoRow>('SELECT * FROM repo WHERE url = ?', [url]))[0];
  const rowById = async (id: number) => (await db.query<RepoRow>('SELECT * FROM repo WHERE id = ?', [id]))[0];

  return {
    list: async () => (await db.query<RepoRow>('SELECT * FROM repo ORDER BY id')).map(toRepo),

    async preview(input: string, opts?: { kind?: RepoKind }): Promise<RepoPreview> {
      if (opts?.kind === 'apk') throw new NotImplementedError('core.repos.preview (apk repository)');
      const url = parseStrictUrl(input);
      const fetched = await fetchIndex(url);
      previews.set(formatUrl(url), { at: clock.now().getTime(), fetched });
      const warningCounts: Record<ContentWarning, number> = { safe: 0, mixed: 0, nsfw: 0 };
      for (const s of fetched.index.sources) warningCounts[s.contentWarning]++;
      return {
        name: fetched.index.name,
        badgeLabel: fetched.index.badgeLabel ?? null,
        host: fetched.finalHost,
        requestedHost: url.host,
        redirected: fetched.finalHost !== url.host,
        sourceCount: fetched.index.sources.length,
        warningCounts,
        signingKey: fetched.index.signingKey,
        noticeText: NOTICE_TEXT,
      };
    },

    async add(input: string, ack: { understood: true; understoodUnsandboxed?: true }, opts?: { kind?: RepoKind }): Promise<Repo> {
      if (opts?.kind === 'apk') throw new NotImplementedError('core.repos.add (apk repository)');
      if ((ack as { understood?: unknown } | undefined)?.understood !== true) throw new ConsentRequiredError();
      const url = parseStrictUrl(input);
      const canonical = formatUrl(url);
      if (await rowByUrl(canonical)) throw new RepoExistsError();

      const now = clock.now().getTime();
      const remembered = previews.get(canonical);
      previews.delete(canonical);
      const fetched = remembered && now - remembered.at <= PREVIEW_TTL_MS ? remembered.fetched : await fetchIndex(url);

      try {
        await db.exec(
          'INSERT INTO repo(url, name, badge_label, signing_key, added_at, consented_at, enabled, last_refreshed_at, key_changed) VALUES (?,?,?,?,?,?,1,?,0)',
          [canonical, fetched.index.name, fetched.index.badgeLabel ?? null, fetched.index.signingKey, now, now, now],
        );
      } catch (e) {
        if (await rowByUrl(canonical)) throw new RepoExistsError();
        throw e;
      }
      const row = (await rowByUrl(canonical)) as RepoRow;
      try {
        await files.write(cachePath(row.id), fetched.bytes);
      } catch (e) {
        await db.exec('DELETE FROM repo WHERE id = ?', [row.id]);
        await files.removeRecursive(`repos/${row.id}`).catch(() => undefined);
        throw e;
      }
      return toRepo(row);
    },

    async refresh(id: number): Promise<RefreshResult> {
      const row = await rowById(id);
      if (!row) throw new RepoNotFoundError(id);
      const fetched = await fetchIndex(parseStrictUrl(row.url));
      if (!canRefreshTo(row.signing_key, fetched.index.signingKey)) {
        await db.exec('UPDATE repo SET key_changed = 1, served_signing_key = ? WHERE id = ?', [fetched.index.signingKey, id]);
        return 'key-changed';
      }
      await files.write(cachePath(id), fetched.bytes);
      await db.exec('UPDATE repo SET name = ?, badge_label = ?, last_refreshed_at = ?, key_changed = 0, served_signing_key = NULL WHERE id = ?', [
        fetched.index.name,
        fetched.index.badgeLabel ?? null,
        clock.now().getTime(),
        id,
      ]);
      return 'ok';
    },

    async remove(id: number): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.exec('UPDATE source_pkg SET repo_id = NULL, enabled = 0 WHERE repo_id = ?', [id]);
        await tx.exec('DELETE FROM repo WHERE id = ?', [id]);
      });
      await files.removeRecursive(`repos/${id}`);
    },
  };
}
