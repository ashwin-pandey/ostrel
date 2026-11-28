import type { Migration } from '../migrate';

// Library range is 0010-0019. Series (`manga`, also used for novels) and their chapters.
export const library: Migration = {
  id: '0010_library',
  statements: [
    `CREATE TABLE manga (
       id INTEGER PRIMARY KEY,
       source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE RESTRICT,
       remote_key TEXT NOT NULL,
       content_type TEXT NOT NULL DEFAULT 'manga' CHECK (content_type IN ('manga','novel')),
       title TEXT NOT NULL,
       cover_url TEXT,
       author TEXT,
       artist TEXT,
       description TEXT,
       status TEXT NOT NULL DEFAULT 'unknown' CHECK (status IN ('unknown','ongoing','completed','hiatus','cancelled','licensed','publishingFinished')),
       genres_json TEXT NOT NULL DEFAULT '[]',
       update_strategy TEXT NOT NULL DEFAULT 'always' CHECK (update_strategy IN ('always','once')),
       in_library INTEGER NOT NULL DEFAULT 0,
       added_at INTEGER,
       last_checked_at INTEGER,
       reading_mode TEXT CHECK (reading_mode IS NULL OR reading_mode IN ('paged-ltr','paged-rtl','vertical','webtoon')),
       UNIQUE (source_id, remote_key)
     )`,
    'CREATE INDEX idx_manga_in_library ON manga(in_library)',
    `CREATE TABLE chapter (
       id INTEGER PRIMARY KEY,
       manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
       remote_key TEXT NOT NULL,
       name TEXT NOT NULL,
       number REAL,
       scanlator TEXT,
       uploaded_at INTEGER,
       read INTEGER NOT NULL DEFAULT 0,
       bookmark INTEGER NOT NULL DEFAULT 0,
       last_page_read INTEGER NOT NULL DEFAULT 0,
       downloaded INTEGER NOT NULL DEFAULT 0,
       missing INTEGER NOT NULL DEFAULT 0,
       position INTEGER NOT NULL,
       UNIQUE (manga_id, remote_key)
     )`,
    'CREATE INDEX idx_chapter_manga_read ON chapter(manga_id, read)',
  ],
};
