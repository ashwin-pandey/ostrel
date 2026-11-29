import { APK_NOTICE_TEXT, NOTICE_TEXT, parseRepoIndex, type ContentWarning, type RepoIndex, type RepoKind } from '@ostrel/shared';
import { type RefreshResult, type RepoPreview, type RepoService } from '../core-api';
import type { RepoRow } from '../db/schema';
import type { Repo } from '../model';
import { fetchRepoResource } from '../net/repo-fetch';
import { formatUrl, parseStrictUrl } from '../net/url';
import type { Ports } from '../ports';
import { ConsentRequiredError, RepoExistsError, RepoNotFoundError } from './errors';
import { canRefreshTo } from './signing';
import { apkCachePath, apkListCachePath, fetchApkRepo, type ApkFetched } from './apk-repo-manager';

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
  ...(r.kind === 'apk' ? { kind: 'apk' as const } : {}),
});

const cachePath = (id: number) => `repos/${id}/catalog.json`;

export function createRepoManager(ports: Ports): RepoService {
  const { db, files, clock } = ports;
  const previews = new Map<string, { at: number; fetched: Fetched }>();
  const apkPreviews = new Map<string, { at: number; fetched: ApkFetched }>();

  async function fetchIndex(url: ReturnType<typeof parseStrictUrl>): Promise<Fetched> {
    const res = await fetchRepoResource(ports, url, { accept: 'application/json, application/gzip' });
    // parseRepoIndex enforces size, gzip, schema and the signingKey/publicKey fingerprint; it throws RepoIndexError.
    const index = parseRepoIndex(res.body);
    return { index, bytes: res.body, finalHost: res.finalUrl.host };
  }

  const rowByUrl = async (url: string) => (await db.query<RepoRow>('SELECT * FROM repo WHERE url = ?', [url]))[0];
  const rowById = async (id: number) => (await db.query<RepoRow>('SELECT * FROM repo WHERE id = ?', [id]))[0];

  async function addApk(typed: ReturnType<typeof parseStrictUrl>): Promise<Repo> {
    const typedKey = formatUrl(typed);
    if (await rowByUrl(typedKey)) throw new RepoExistsError();
    const now = clock.now().getTime();
    const remembered = apkPreviews.get(typedKey);
    apkPreviews.delete(typedKey);
    const fetched = remembered && now - remembered.at <= PREVIEW_TTL_MS ? remembered.fetched : await fetchApkRepo(ports, typed);
    const canonical = formatUrl(fetched.url); // a legacy index_v2 moves the repository to the newer address
    if (canonical !== typedKey && (await rowByUrl(canonical))) throw new RepoExistsError();
    try {
      await db.exec(
        "INSERT INTO repo(url, name, badge_label, signing_key, added_at, consented_at, enabled, last_refreshed_at, key_changed, kind) VALUES (?,?,?,?,?,?,1,?,0,'apk')",
        [canonical, fetched.store.name, fetched.store.badgeLabel || null, fetched.store.signingKey, now, now, now],
      );
    } catch (e) {
      if (await rowByUrl(canonical)) throw new RepoExistsError();
      throw e;
    }
    const row = (await rowByUrl(canonical)) as RepoRow;
    try {
      await files.write(apkCachePath(row.id), fetched.storeBytes);
      if (fetched.listBytes) await files.write(apkListCachePath(row.id), fetched.listBytes);
    } catch (e) {
      await db.exec('DELETE FROM repo WHERE id = ?', [row.id]);
      await files.removeRecursive(`repos/${row.id}`).catch(() => undefined);
      throw e;
    }
    return toRepo(row);
  }

  async function refreshApk(row: RepoRow): Promise<RefreshResult> {
    const fetched = await fetchApkRepo(ports, parseStrictUrl(row.url));
    if (!canRefreshTo(row.signing_key, fetched.store.signingKey)) {
      await db.exec('UPDATE repo SET key_changed = 1, served_signing_key = ? WHERE id = ?', [fetched.store.signingKey, row.id]);
      return 'key-changed';
    }
    await files.write(apkCachePath(row.id), fetched.storeBytes);
    if (fetched.listBytes) await files.write(apkListCachePath(row.id), fetched.listBytes);
    await db.exec('UPDATE repo SET name = ?, badge_label = ?, last_refreshed_at = ?, key_changed = 0, served_signing_key = NULL WHERE id = ?', [fetched.store.name, fetched.store.badgeLabel || null, clock.now().getTime(), row.id]);
    return 'ok';
  }

  return {
    list: async () => (await db.query<RepoRow>('SELECT * FROM repo ORDER BY id')).map(toRepo),

    async preview(input: string, opts?: { kind?: RepoKind }): Promise<RepoPreview> {
      const url = parseStrictUrl(input);
      if (opts?.kind === 'apk') {
        const fetched = await fetchApkRepo(ports, url);
        apkPreviews.set(formatUrl(url), { at: clock.now().getTime(), fetched });
        const warningCounts: Record<ContentWarning, number> = { safe: 0, mixed: 0, nsfw: 0 };
        for (const e of fetched.extensions) warningCounts[e.contentWarning]++;
        return {
          name: fetched.store.name, badgeLabel: fetched.store.badgeLabel || null, host: fetched.finalHost, requestedHost: url.host, redirected: fetched.finalHost !== url.host,
          sourceCount: fetched.extensions.reduce((n, e) => n + e.sources.length, 0), warningCounts, signingKey: fetched.store.signingKey,
          noticeText: NOTICE_TEXT, kind: 'apk', unsandboxedNoticeText: APK_NOTICE_TEXT,
        };
      }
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
      if ((ack as { understood?: unknown } | undefined)?.understood !== true) throw new ConsentRequiredError();
      const isApk = opts?.kind === 'apk';
      // The second notice is its own tick: the first one says sources are sandboxed, which is not true for extensions.
      if (isApk && (ack as { understoodUnsandboxed?: unknown }).understoodUnsandboxed !== true) throw new ConsentRequiredError();
      const url = parseStrictUrl(input);
      if (isApk) return addApk(url);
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
      if (row.kind === 'apk') return refreshApk(row);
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
