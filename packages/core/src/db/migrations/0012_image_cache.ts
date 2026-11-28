import type { Migration } from '../migrate';

// Library range (0010-0019). The plan named this 0011, which the categories/history migration already holds.
// `image_pin` remembers pins for images that are not cached yet (a library cover is pinned when the series is added,
// before the cover is ever loaded); `clear` empties the cache but keeps the pins.
export const imageCache: Migration = {
  id: '0012_image_cache',
  statements: [
    `CREATE TABLE image_cache (
       key TEXT PRIMARY KEY,
       size INTEGER NOT NULL,
       mime TEXT NOT NULL,
       last_used INTEGER NOT NULL,
       pinned INTEGER NOT NULL DEFAULT 0
     )`,
    'CREATE INDEX idx_image_cache_evict ON image_cache(pinned, last_used)',
    'CREATE TABLE image_pin (key TEXT PRIMARY KEY)',
  ],
};
