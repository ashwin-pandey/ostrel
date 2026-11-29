import type { Migration } from '../migrate';

// Downloads range (0020-0029). `pages_key` is a hash of the ordered page address list, stored when a chapter's page list
// is first fetched and compared on resume: a source that now lists different pages (even the same number of them)
// restarts the chapter cleanly, so old and new pages are never mixed. NULL until the first fetch of a row.
export const downloadPagesKey: Migration = {
  id: '0022_download_pages_key',
  statements: ['ALTER TABLE download ADD COLUMN pages_key TEXT'],
};
