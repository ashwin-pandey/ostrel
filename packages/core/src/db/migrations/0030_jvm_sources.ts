import type { Migration } from '../migrate';

/**
 * APK extension sources (decision D8, ITT-98 J1.5). Every existing row is a JavaScript catalog source, so the new
 * columns default to that. The signer certificate of an APK package goes in `source_pkg.signing_key`, which already
 * has `UNIQUE (signing_key, pkg_id)`.
 */
export const jvmSources: Migration = {
  id: '0030_jvm_sources',
  statements: [
    "ALTER TABLE repo ADD COLUMN kind TEXT NOT NULL DEFAULT 'catalog' CHECK (kind IN ('catalog','apk'))",
    "ALTER TABLE source_pkg ADD COLUMN backend TEXT NOT NULL DEFAULT 'js' CHECK (backend IN ('js','jvm'))",
    'ALTER TABLE source_pkg ADD COLUMN apk_sha256 TEXT',
    'ALTER TABLE source_pkg ADD COLUMN lib_version INTEGER',
    'ALTER TABLE source_pkg ADD COLUMN android_perms_json TEXT',
    // Domains an APK source actually contacted (APKs declare none). Shown to the user; strict mode may use it later.
    `CREATE TABLE source_contacted_domain (
       source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
       domain TEXT NOT NULL,
       first_at INTEGER NOT NULL,
       last_at INTEGER NOT NULL,
       count INTEGER NOT NULL DEFAULT 1,
       PRIMARY KEY (source_id, domain)
     )`,
  ],
};
