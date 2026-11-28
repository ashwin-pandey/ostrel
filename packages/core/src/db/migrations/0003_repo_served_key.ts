import type { Migration } from '../migrate';

export const repoServedKey: Migration = {
  id: '0003_repo_served_key',
  statements: [
    // The signing key a repository's URL serves now, recorded when it differs from the pinned key (NULL otherwise).
    'ALTER TABLE repo ADD COLUMN served_signing_key TEXT',
  ],
};
