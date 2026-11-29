import { registerPlugin } from '@capacitor/core';
import type { DbCryptoPort, DbInspection } from '@ostrel/core';
import { normalizePath } from './files';

/**
 * Where the database file is, relative to the storage root. The SQLite plugin is configured to keep it here
 * (`iosDatabaseLocation` in capacitor.config.ts), which is also where core's file port can reach it to swap in an encrypted copy.
 */
export const DB_PATH = 'db/ostrelSQLite.db';

/**
 * The native `DbCrypto` plugin (SecretsPlugin.swift). **No method takes or returns a key.** The native side makes the key, keeps
 * it in the Keychain under the SQLite plugin's own item (so the plugin can open the file by itself) and uses it for `inspect` and
 * `exportEncrypted`.
 */
export type DbCryptoPluginLike = {
  keyState(): Promise<{ state: string }>;
  createKey(): Promise<void>;
  deleteKey(): Promise<void>;
  inspect(options: { path: string }): Promise<unknown>;
  exportEncrypted(options: { from: string; to: string }): Promise<void>;
};

function coded(message: string): Error {
  return Object.assign(new Error(message), { code: 'internal' });
}

const MAX_TABLES = 500;
const TABLE_NAME = /^[A-Za-z0-9_]{1,64}$/;
const MAX_INTEGRITY = 200;

/** What the native side says about a file, checked field by field: the conversion decides on this, so a guess is refused. */
function toInspection(value: unknown): DbInspection {
  if (typeof value !== 'object' || value === null) throw coded('the database check returned something unexpected');
  const v = value as Record<string, unknown>;
  if (v.kind === 'missing') return { kind: 'missing' };
  if (v.kind === 'unreadable') return { kind: 'unreadable' };
  if (v.kind !== 'plain' && v.kind !== 'encrypted') throw coded('the database check returned an unknown kind');
  if (typeof v.integrity !== 'string' || typeof v.tables !== 'object' || v.tables === null || !Number.isSafeInteger(v.userVersion)) {
    throw coded('the database check did not report its facts');
  }
  const entries = Object.entries(v.tables as Record<string, unknown>);
  if (entries.length > MAX_TABLES) throw coded('the database check reported too many tables');
  const tables: Record<string, number> = {};
  for (const [name, count] of entries) {
    if (!TABLE_NAME.test(name) || !Number.isSafeInteger(count) || (count as number) < 0) throw coded('the database check reported a bad table');
    tables[name] = count as number;
  }
  return { kind: v.kind, integrity: v.integrity.slice(0, MAX_INTEGRITY), tables, userVersion: v.userVersion as number };
}

export function createIosDbCrypto(plugin: DbCryptoPluginLike = registerPlugin<DbCryptoPluginLike>('DbCrypto')): DbCryptoPort {
  return {
    async keyState() {
      const { state } = await plugin.keyState();
      if (state !== 'present' && state !== 'absent') throw coded('the database key state is not known');
      return state;
    },
    async createKey() {
      await plugin.createKey();
    },
    async deleteKey() {
      await plugin.deleteKey();
    },
    async inspect(path) {
      return toInspection(await plugin.inspect({ path: normalizePath(path) }));
    },
    async exportEncrypted(from, to) {
      await plugin.exportEncrypted({ from: normalizePath(from), to: normalizePath(to) });
    },
  };
}
