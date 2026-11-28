import type { Migration } from '../migrate';

/** Per-source state written through the host API: the encrypted cookie jar and the 1 MB key-value storage. */
export const sourceState: Migration = {
  id: '0004_source_state',
  statements: [
    // blob is base64(nonce + XChaCha20-Poly1305 ciphertext); the key lives in SecretPort, never here
    `CREATE TABLE source_cookie_jar (
       source_id INTEGER PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE,
       blob TEXT NOT NULL,
       updated_at INTEGER NOT NULL
     )`,
    `CREATE TABLE source_storage (
       source_id INTEGER NOT NULL REFERENCES source(id) ON DELETE CASCADE,
       key TEXT NOT NULL,
       value TEXT NOT NULL,
       PRIMARY KEY (source_id, key)
     )`,
  ],
};
