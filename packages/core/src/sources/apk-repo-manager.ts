import { parseApkExtensionList, parseApkStore, parseLegacyApkList, ApkIndexError, type ApkRepoEntry, type ApkStore } from '@ostrel/shared';
import { fetchRepoResource } from '../net/repo-fetch';
import { formatUrl, parseStrictUrl, resolveUrl } from '../net/url';
import type { HttpUrl, Ports } from '../ports';

/** What was fetched for an APK repository: the store, its extensions, and the exact bytes to cache. */
export type ApkFetched = {
  store: ApkStore;
  extensions: ApkRepoEntry[];
  skipped: number;
  storeBytes: Uint8Array;
  /** The separate list (extension list address, or the legacy index), when there is one. */
  listBytes: Uint8Array | null;
  finalHost: string;
  /** The address the repository is stored under (a legacy `index_v2` replaces the one typed). */
  url: HttpUrl;
};

export const apkCachePath = (id: number) => `repos/${id}/index.bin`;
export const apkListCachePath = (id: number) => `repos/${id}/list.bin`;
const LEGACY_SUFFIX = '/index.min.json';

/** The directory of a legacy repository, with no trailing slash: where `apk/` lives. */
export const legacyBase = (url: HttpUrl) => formatUrl(url).slice(0, -LEGACY_SUFFIX.length);

export async function fetchApkRepo(ports: Ports, url: HttpUrl, depth = 0): Promise<ApkFetched> {
  const accept = 'application/octet-stream, application/json, application/gzip';
  if (url.pathAndQuery.endsWith(LEGACY_SUFFIX)) {
    // Legacy: identity from repo.json next to the index, the list from index.min.json.
    const metaUrl = resolveUrl(url, 'repo.json');
    const meta = await fetchRepoResource(ports, metaUrl, { accept });
    const store = parseApkStore(meta.body);
    if (!store.legacy) throw new ApkIndexError('INVALID', 'repo.json is not a legacy repository description');
    if (store.indexV2 && depth === 0) {
      let next: HttpUrl | undefined;
      try {
        next = parseStrictUrl(store.indexV2);
      } catch {
        next = undefined; // an unusable newer address: stay on the legacy index
      }
      if (next) return fetchApkRepo(ports, next, 1);
    }
    const list = await fetchRepoResource(ports, url, { accept });
    const parsed = parseLegacyApkList(list.body, store, legacyBase(url));
    return { store, ...parsed, storeBytes: meta.body, listBytes: list.body, finalHost: list.finalUrl.host, url };
  }
  const res = await fetchRepoResource(ports, url, { accept });
  const store = parseApkStore(res.body);
  if (store.legacy) throw new ApkIndexError('INVALID', 'a legacy repository address must end in /index.min.json');
  if (store.extensions) return { store, extensions: store.extensions, skipped: store.skipped, storeBytes: res.body, listBytes: null, finalHost: res.finalUrl.host, url };
  if (!store.extensionListUrl) throw new ApkIndexError('INVALID', 'the store lists no extensions');
  const list = await fetchRepoResource(ports, parseStrictUrl(store.extensionListUrl), { accept });
  const parsed = parseApkExtensionList(list.body, store);
  return { store, ...parsed, storeBytes: res.body, listBytes: list.body, finalHost: res.finalUrl.host, url };
}

/** Reads the cached index of an APK repository back into entries (what `planInstall` and `available` work from). */
export async function loadApkCache(ports: Ports, repo: { id: number; url: string }): Promise<{ store: ApkStore; extensions: ApkRepoEntry[] }> {
  const store = parseApkStore(await ports.files.read(apkCachePath(repo.id)));
  if (store.extensions) return { store, extensions: store.extensions };
  const list = await ports.files.read(apkListCachePath(repo.id));
  if (store.legacy) return { store, extensions: parseLegacyApkList(list, store, legacyBase(parseStrictUrl(repo.url))).extensions };
  return { store, extensions: parseApkExtensionList(list, store).extensions };
}
