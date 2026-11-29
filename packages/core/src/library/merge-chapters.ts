import type { SChapter } from '@ostrel/shared';
import type { Chapter } from '../core-api';
import { parseChapterNumber } from './chapter-recognition';

export class EmptyChapterListError extends Error {
  constructor() {
    super('the source returned no chapters for a series that has chapters; nothing was changed');
    this.name = 'EmptyChapterListError';
  }
}

export type NewChapter = {
  remoteKey: string;
  name: string;
  number: number | null;
  scanlator: string | null;
  uploadedAt: number;
  /** When the Updates feed first saw it; null for the first fetch of a series, which never reaches the feed. */
  foundAt: number | null;
  /** 0 is the newest chapter as returned by the source. */
  position: number;
};

/** Only the fields that changed. Never carries read, bookmark, lastPageRead or downloaded. */
export type ChapterPatch = { id: number } & Partial<{
  name: string;
  number: number | null;
  scanlator: string | null;
  uploadedAt: number;
  position: number;
  missing: boolean;
}>;

export type MergeResult = {
  insert: NewChapter[];
  update: ChapterPatch[];
  /** Row ids to delete. */
  remove: number[];
  /** Row ids to keep but flag missing (gone from the source, yet read, bookmarked or downloaded). */
  markMissing: number[];
  newCount: number;
};

function numberFor(f: SChapter, mangaTitle: string): number | null {
  const n = parseChapterNumber(mangaTitle, f.name, f.number);
  return n === -1 ? null : n;
}

/**
 * Pure merge of a freshly fetched chapter list into the stored one, matched by remote key. Keeps everything the
 * reader owns (read, bookmark, progress, downloads) and decides what to insert, patch, delete or flag missing.
 * Throws EmptyChapterListError, changing nothing, if the source returned nothing for a series that has chapters.
 */
export function mergeChapters(existing: readonly Chapter[], fetched: readonly SChapter[], now: number, opts: { mangaTitle?: string } = {}): MergeResult {
  if (fetched.length === 0 && existing.length > 0) throw new EmptyChapterListError();

  const title = opts.mangaTitle ?? '';
  const byKey = new Map(existing.map((c) => [c.remoteKey, c]));
  const seen = new Set<string>();
  const result: MergeResult = { insert: [], update: [], remove: [], markMissing: [], newCount: 0 };

  let position = 0;
  for (const f of fetched) {
    if (seen.has(f.key)) continue; // the first of a duplicate key wins
    seen.add(f.key);
    const pos = position++;
    const number = numberFor(f, title);
    const old = byKey.get(f.key);

    if (!old) {
      result.insert.push({ remoteKey: f.key, name: f.name, number, scanlator: f.scanlator ?? null, uploadedAt: f.uploadedAt ?? now, foundAt: existing.length === 0 ? null : now, position: pos });
      continue;
    }

    const patch: ChapterPatch = { id: old.id };
    if (old.name !== f.name) patch.name = f.name;
    if (old.number !== number) patch.number = number;
    if (old.scanlator !== (f.scanlator ?? null)) patch.scanlator = f.scanlator ?? null;
    if (f.uploadedAt !== undefined && old.uploadedAt !== f.uploadedAt) patch.uploadedAt = f.uploadedAt;
    if (old.position !== pos) patch.position = pos;
    if (old.missing) patch.missing = false;
    if (Object.keys(patch).length > 1) result.update.push(patch);
  }

  for (const old of existing) {
    if (seen.has(old.remoteKey)) continue;
    if (old.read || old.downloaded || old.bookmark) {
      if (!old.missing) result.markMissing.push(old.id);
    } else {
      result.remove.push(old.id);
    }
  }

  result.newCount = result.insert.length;
  return result;
}
