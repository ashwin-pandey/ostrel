import type { ContentType, MangaStatus, ReadingMode, UpdateStrategy } from '@ostrel/shared';
import type { LibraryItem, Manga } from '../core-api';

/** The `manga` table as stored. */
export type MangaRow = {
  id: number;
  source_id: number;
  remote_key: string;
  content_type: ContentType;
  title: string;
  cover_url: string | null;
  author: string | null;
  artist: string | null;
  description: string | null;
  status: MangaStatus;
  genres_json: string;
  update_strategy: UpdateStrategy;
  in_library: number;
  added_at: number | null;
  last_checked_at: number | null;
  reading_mode: ReadingMode | null;
};

function parseGenres(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((g): g is string => typeof g === 'string') : [];
  } catch {
    return [];
  }
}

export const toManga = (r: MangaRow): Manga => ({
  id: r.id,
  sourceId: r.source_id,
  contentType: r.content_type,
  remoteKey: r.remote_key,
  title: r.title,
  coverUrl: r.cover_url,
  author: r.author,
  artist: r.artist,
  description: r.description,
  status: r.status,
  genres: parseGenres(r.genres_json),
  updateStrategy: r.update_strategy,
  inLibrary: r.in_library === 1,
  addedAt: r.added_at,
  lastCheckedAt: r.last_checked_at,
  readingMode: r.reading_mode,
});

export type LibraryRow = MangaRow & { unread_count: number; downloaded_count: number; last_read_at: number | null };

export const toLibraryItem = (r: LibraryRow): LibraryItem => ({
  ...toManga(r),
  unreadCount: r.unread_count,
  downloadedCount: r.downloaded_count,
  lastReadAt: r.last_read_at,
});
