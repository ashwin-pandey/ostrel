import { parseApkExtensionList, parseApkStore, parseLegacyApkList, ApkIndexError, type ApkRepoEntry, type ApkStore } from '@ostrel/shared';
import { fetchRepoResource } from '../net/repo-fetch';
import { formatUrl, parseStrictUrl } from '../net/url';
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
const ACCEPT = 'application/octet-stream, application/json, application/gzip';

/** The directory of a legacy repository, with no trailing slash: where `apk/` lives. */
export const legacyBase = (url: HttpUrl) => formatUrl(url).slice(0, -LEGACY_SUFFIX.length);

/** The typed address without query or fragment, split into its directory (ending in `/`) and last segment. */
function splitAddress(url: HttpUrl): { dir: string; last: string } {
  const path = url.pathAndQuery.split('?', 1)[0] as string;
  const i = path.lastIndexOf('/');
  return { dir: path.slice(0, i + 1), last: path.slice(i + 1) };
}
const at = (url: HttpUrl, pathAndQuery: string): HttpUrl => ({ ...url, pathAndQuery });

/** Legacy repository in `dir`: identity from `repo.json`, the list from `index.min.json`; the stored address is the latter. */
async function legacyFlow(ports: Ports, from: HttpUrl, dir: string, depth: number, have?: Uint8Array): Promise<ApkFetched> {
  const metaBody = have ?? (await fetchRepoResource(ports, at(from, `${dir}repo.json`), { accept: ACCEPT })).body;
  const store = parseApkStore(metaBody);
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
  const listUrl = at(from, `${dir}index.min.json`);
  const list = await fetchRepoResource(ports, listUrl, { accept: ACCEPT });
  const parsed = parseLegacyApkList(list.body, store, legacyBase(listUrl));
  return { store, ...parsed, storeBytes: metaBody, listBytes: list.body, finalHost: list.finalUrl.host, url: listUrl };
}

/** A store index at `url`; a legacy `repo.json` found there hands over to the legacy flow in the same directory. */
async function storeFlow(ports: Ports, url: HttpUrl, depth: number): Promise<ApkFetched> {
  const res = await fetchRepoResource(ports, url, { accept: ACCEPT });
  const store = parseApkStore(res.body);
  if (store.legacy) return legacyFlow(ports, url, splitAddress(url).dir, depth, res.body); // the description is already in hand
  if (store.extensions) return { store, extensions: store.extensions, skipped: store.skipped, storeBytes: res.body, listBytes: null, finalHost: res.finalUrl.host, url: at(url, url.pathAndQuery.split('?', 1)[0] as string) };
  if (!store.extensionListUrl) throw new ApkIndexError('INVALID', 'the store lists no extensions');
  const list = await fetchRepoResource(ports, parseStrictUrl(store.extensionListUrl), { accept: ACCEPT });
  const parsed = parseApkExtensionList(list.body, store);
  return { store, ...parsed, storeBytes: res.body, listBytes: list.body, finalHost: res.finalUrl.host, url: at(url, url.pathAndQuery.split('?', 1)[0] as string) };
}

/**
 * Reads a repository from whatever address was typed. A directory (with or without the closing slash), `repo.json`,
 * `index.json` and `index.min.json` all reach the same legacy repository, stored as `<dir>/index.min.json`; a new-style
 * store (protobuf or JSON) is read where it was typed; a legacy `repo.json` at any other address derives its sibling index.
 */
export async function fetchApkRepo(ports: Ports, typed: HttpUrl, depth = 0): Promise<ApkFetched> {
  const { dir, last } = splitAddress(typed);
  if (last === 'repo.json' || last === 'index.min.json') return legacyFlow(ports, typed, dir, depth);
  if (last === 'index.json') {
    try {
      return await storeFlow(ports, at(typed, `${dir}index.json`), depth); // a new-style store, or a legacy list that hands over
    } catch (e) {
      if (!(e instanceof ApkIndexError) || e.code !== 'INVALID') throw e;
      return legacyFlow(ports, typed, dir, depth); // the full legacy list: use repo.json and index.min.json next to it
    }
  }
  if (last === '' || !last.includes('.')) {
    // A directory address, with or without the closing slash.
    const base = last === '' ? dir : `${dir}${last}/`;
    try {
      return await legacyFlow(ports, typed, base, depth);
    } catch (first) {
      try {
        return await storeFlow(ports, at(typed, `${base}index.json`), depth);
      } catch {
        throw first; // report what the more likely (legacy) reading found
      }
    }
  }
  return storeFlow(ports, typed, depth);
}

/** Reads the cached index of an APK repository back into entries (what `planInstall` and `available` work from). */
export async function loadApkCache(ports: Ports, repo: { id: number; url: string }): Promise<{ store: ApkStore; extensions: ApkRepoEntry[] }> {
  const store = parseApkStore(await ports.files.read(apkCachePath(repo.id)));
  if (store.extensions) return { store, extensions: store.extensions };
  const list = await ports.files.read(apkListCachePath(repo.id));
  if (store.legacy) return { store, extensions: parseLegacyApkList(list, store, legacyBase(parseStrictUrl(repo.url))).extensions };
  return { store, extensions: parseApkExtensionList(list, store).extensions };
}
