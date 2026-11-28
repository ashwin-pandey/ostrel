import type { Migration } from '../migrate';

// Migration ranges: 0001-0009 core, 0010-0019 library, 0020-0029 downloads, 0030+ other. Never reuse a number.
export const init: Migration = {
  id: '0001_init',
  statements: [
    `CREATE TABLE repo (
       id INTEGER PRIMARY KEY,
       url TEXT NOT NULL UNIQUE,
       name TEXT NOT NULL,
       badge_label TEXT,
       signing_key TEXT NOT NULL,
       added_at INTEGER NOT NULL,
       consented_at INTEGER NOT NULL,
       enabled INTEGER NOT NULL DEFAULT 1,
       last_refreshed_at INTEGER
     )`,
    `CREATE TABLE source_pkg (
       id INTEGER PRIMARY KEY,
       repo_id INTEGER REFERENCES repo(id) ON DELETE SET NULL,
       pkg_id TEXT NOT NULL,
       version INTEGER NOT NULL,
       sdk INTEGER NOT NULL,
       lang TEXT,
       sha256 TEXT NOT NULL,
       content_warning TEXT NOT NULL CHECK (content_warning IN ('safe','mixed','nsfw')),
       domains_json TEXT NOT NULL,
       perms_json TEXT NOT NULL,
       signing_key TEXT NOT NULL,
       trusted_at INTEGER,
       enabled INTEGER NOT NULL DEFAULT 1,
       error_count_24h INTEGER NOT NULL DEFAULT 0,
       UNIQUE (signing_key, pkg_id)
     )`,
    'CREATE INDEX idx_source_pkg_repo_id ON source_pkg(repo_id)',
    `CREATE TABLE source (
       id INTEGER PRIMARY KEY,
       source_pkg_id INTEGER NOT NULL REFERENCES source_pkg(id) ON DELETE CASCADE,
       key TEXT NOT NULL,
       name TEXT NOT NULL,
       lang TEXT NOT NULL,
       home_url TEXT,
       message TEXT,
       pinned INTEGER NOT NULL DEFAULT 0,
       UNIQUE (source_pkg_id, key)
     )`,
    'CREATE TABLE app_setting (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  ],
};
