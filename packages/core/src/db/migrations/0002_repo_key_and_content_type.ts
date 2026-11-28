import type { Migration } from '../migrate';

export const repoKeyAndContentType: Migration = {
  id: '0002_repo_key_and_content_type',
  statements: [
    'ALTER TABLE repo ADD COLUMN key_changed INTEGER NOT NULL DEFAULT 0',
    "ALTER TABLE source_pkg ADD COLUMN content_type TEXT NOT NULL DEFAULT 'manga' CHECK (content_type IN ('manga','novel'))",
  ],
};
