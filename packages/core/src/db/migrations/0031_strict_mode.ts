import type { Migration } from '../migrate';

/** Strict mode for Android packages (ITT-98 L16): hosts the user approved per package, and a pending state for refused hosts. */
export const strictMode: Migration = {
  id: '0031_strict_mode',
  statements: [
    "ALTER TABLE source_contacted_domain ADD COLUMN state TEXT NOT NULL DEFAULT 'seen' CHECK (state IN ('seen','pending'))",
    `CREATE TABLE source_pkg_host (
       source_pkg_id INTEGER NOT NULL REFERENCES source_pkg(id) ON DELETE CASCADE,
       host TEXT NOT NULL,
       approved_at INTEGER NOT NULL,
       PRIMARY KEY (source_pkg_id, host)
     )`,
  ],
};
