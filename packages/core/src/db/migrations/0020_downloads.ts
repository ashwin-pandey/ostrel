import type { Migration } from '../migrate';

// Downloads range (0020-0029). One `download` row per chapter (UNIQUE), one `download_page` row per finished page.
// Pause is queue-level, not a row state. Deleting a chapter cascades to both tables.
export const downloads: Migration = {
  id: '0020_downloads',
  statements: [
    `CREATE TABLE download (
       id INTEGER PRIMARY KEY,
       chapter_id INTEGER NOT NULL UNIQUE REFERENCES chapter(id) ON DELETE CASCADE,
       state TEXT NOT NULL CHECK (state IN ('queued','running','done','failed')),
       page_count INTEGER,
       bytes INTEGER NOT NULL DEFAULT 0,
       error TEXT,
       attempts INTEGER NOT NULL DEFAULT 0,
       priority INTEGER NOT NULL DEFAULT 0,
       queued_at INTEGER NOT NULL,
       started_at INTEGER,
       finished_at INTEGER
     )`,
    `CREATE TABLE download_page (
       download_id INTEGER NOT NULL REFERENCES download(id) ON DELETE CASCADE,
       idx INTEGER NOT NULL,
       file TEXT NOT NULL,
       mime TEXT NOT NULL,
       bytes INTEGER NOT NULL,
       PRIMARY KEY (download_id, idx)
     )`,
    'CREATE INDEX idx_download_queue ON download(state, priority DESC, queued_at)',
  ],
};
