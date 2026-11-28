import { formatUrl, parseStrictUrl } from '../net/url';

export const BACKUP_FORMAT = 'ostrel-backup';
export const BACKUP_VERSION = 1;
/** A backup file is JSON text for a library, not content; anything larger is refused before it is parsed. */
export const MAX_BACKUP_BYTES = 20 * 1024 * 1024;

const MAX_REPOS = 200;
const MAX_CATEGORIES = 500;
const MAX_NAME = 200;

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

export class BackupVersionError extends Error {
  constructor(version: number) {
    super(`this backup is version ${version}; this app understands version ${BACKUP_VERSION} and older`);
    this.name = 'BackupVersionError';
  }
}

/** How a source is named in a backup: by who signed it, its package and its key, never by row id. */
export type SourceRef = { signingKey: string; pkgId: string; sourceKey: string };

export type BackupLibraryEntry = {
  source: SourceRef;
  remoteKey: string;
  contentType: string;
  title: string;
  coverUrl: string | null;
  author: string | null;
  artist: string | null;
  description: string | null;
  status: string;
  genres: string[];
  updateStrategy: string;
  addedAt: number | null;
  readingMode: string | null;
  categories: string[];
  chapters: { remoteKey: string; read: boolean; bookmark: boolean; lastPageRead: number }[];
};

export type BackupHistoryEntry = { source: SourceRef; mangaKey: string; chapterKey: string; day: number; readAt: number; durationS: number };

export type BackupFile = {
  format: typeof BACKUP_FORMAT;
  version: number;
  createdAt: string;
  repos: { url: string; name: string }[];
  categories: { name: string; sort: number; hidden: boolean }[];
  library: BackupLibraryEntry[];
  history: BackupHistoryEntry[];
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Checks the envelope only: size, UTF-8, JSON, format name, version and that the four lists are lists. What is inside
 * the lists is untrusted and is cleaned by `cleanRepos` and `cleanCategories` before anything uses it.
 */
export function parseBackup(data: Uint8Array): { repos: unknown[]; categories: unknown[]; library: unknown[]; history: unknown[] } {
  if (data.length > MAX_BACKUP_BYTES) throw new BackupFormatError('the file is too large to be a backup');
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
  } catch {
    throw new BackupFormatError('the file is not a readable backup');
  }
  if (!isRecord(json) || json['format'] !== BACKUP_FORMAT) throw new BackupFormatError('the file is not an Ostrel backup');
  const version = json['version'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) throw new BackupFormatError('the backup has no valid version');
  if (version > BACKUP_VERSION) throw new BackupVersionError(version);
  const lists = {} as Record<'repos' | 'categories' | 'library' | 'history', unknown[]>;
  for (const key of ['repos', 'categories', 'library', 'history'] as const) {
    const value = json[key];
    if (!Array.isArray(value)) throw new BackupFormatError(`the backup is missing its ${key} list`);
    lists[key] = value;
  }
  return lists;
}

/** Repositories with a valid https address (the strict parser), in canonical form, without duplicates. */
export function cleanRepos(raw: readonly unknown[]): { url: string; name: string }[] {
  const out: { url: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_REPOS) break;
    if (!isRecord(item) || typeof item['url'] !== 'string') continue;
    let parsed;
    try {
      parsed = parseStrictUrl(item['url']);
    } catch {
      continue;
    }
    const url = formatUrl(parsed);
    if (seen.has(url)) continue;
    seen.add(url);
    const name = typeof item['name'] === 'string' ? item['name'].trim().slice(0, MAX_NAME) : '';
    out.push({ url, name: name === '' ? parsed.host : name });
  }
  return out;
}

/** Categories with a usable name (1 to 200 characters), without duplicates (ignoring case), in file order. */
export function cleanCategories(raw: readonly unknown[]): { name: string; hidden: boolean }[] {
  const out: { name: string; hidden: boolean }[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (out.length >= MAX_CATEGORIES) break;
    if (!isRecord(item) || typeof item['name'] !== 'string') continue;
    const name = item['name'].trim();
    if (name === '' || name.length > MAX_NAME || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, hidden: item['hidden'] === true });
  }
  return out;
}
