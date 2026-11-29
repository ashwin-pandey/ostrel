import type { Migration } from '../migrate';

// Downloads range (0020-0029). `found_at` is when a refresh first saw the chapter (NULL for the first fetch of a series,
// so it never reaches the Updates feed); `last_new_chapter_at` drives the per-series check interval.
export const updates: Migration = {
  id: '0021_updates',
  statements: [
    'ALTER TABLE chapter ADD COLUMN found_at INTEGER',
    'ALTER TABLE manga ADD COLUMN last_new_chapter_at INTEGER',
    'CREATE INDEX idx_chapter_found_at ON chapter(found_at)',
  ],
};
