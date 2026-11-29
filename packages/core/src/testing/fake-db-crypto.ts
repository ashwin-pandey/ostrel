import type { DbCryptoPort, DbInspection, FilePort } from '../ports';

/** What a fake database "contains": enough to check that a conversion kept every row. */
export type FakeDbContent = { tables: Record<string, number>; userVersion: number; integrity?: string };

const MAGIC = 'ostrel-fake-db\n';
const enc = new TextEncoder();
const dec = new TextDecoder();

export type FakeDbCrypto = DbCryptoPort & {
  /** The current key id, or null when no key is stored (a new key gets the next id). */
  keyId(): number | null;
  /** Tests: change what `exportEncrypted` writes (a lost table, a changed count, a bad integrity, a changed version). */
  tamperExport?: (content: FakeDbContent) => FakeDbContent;
  /** Every call made on the port, in order. */
  calls: string[];
};

/** Writes a plain fake database file. */
export async function writeFakePlainDb(files: FilePort, path: string, content: FakeDbContent): Promise<void> {
  await files.write(path, enc.encode(`${MAGIC}PLAIN\n${JSON.stringify({ integrity: 'ok', ...content })}`));
}

/** Writes an encrypted fake database file under key id `keyId`. */
export async function writeFakeEncryptedDb(files: FilePort, path: string, keyId: number, content: FakeDbContent): Promise<void> {
  await files.write(path, enc.encode(`${MAGIC}ENC:${keyId}\n${JSON.stringify({ integrity: 'ok', ...content })}`));
}

/**
 * A DbCryptoPort over a FilePort: database files are small text files with a header saying plain or encrypted-under-key-N, so
 * everything the conversion checks (readable with the current key, row counts, user_version, integrity) can be tested without SQLite.
 */
export function createFakeDbCrypto(files: FilePort): FakeDbCrypto {
  let key: number | null = null;
  let next = 1;
  const calls: string[] = [];
  const parse = async (path: string): Promise<{ header: string; content: Required<FakeDbContent> } | 'missing' | 'garbage'> => {
    let bytes: Uint8Array;
    try {
      bytes = await files.read(path);
    } catch {
      return 'missing';
    }
    const text = dec.decode(bytes);
    if (!text.startsWith(MAGIC)) return 'garbage';
    const rest = text.slice(MAGIC.length);
    const nl = rest.indexOf('\n');
    if (nl < 0) return 'garbage';
    try {
      const content = JSON.parse(rest.slice(nl + 1)) as Required<FakeDbContent>;
      return { header: rest.slice(0, nl), content };
    } catch {
      return 'garbage'; // a torn file
    }
  };

  const port: FakeDbCrypto = {
    calls,
    keyId: () => key,
    async keyState() {
      calls.push('keyState');
      return key === null ? 'absent' : 'present';
    },
    async createKey() {
      calls.push('createKey');
      key = next++;
    },
    async deleteKey() {
      calls.push('deleteKey');
      key = null;
    },
    async inspect(path): Promise<DbInspection> {
      calls.push('inspect');
      const f = await parse(path);
      if (f === 'missing') return { kind: 'missing' };
      if (f === 'garbage') return { kind: 'unreadable' };
      if (f.header === 'PLAIN') return { kind: 'plain', integrity: f.content.integrity, tables: f.content.tables, userVersion: f.content.userVersion };
      if (f.header === `ENC:${key}`) return { kind: 'encrypted', integrity: f.content.integrity, tables: f.content.tables, userVersion: f.content.userVersion };
      return { kind: 'unreadable' }; // encrypted under another key, or no key at all
    },
    async exportEncrypted(from, to) {
      calls.push('exportEncrypted');
      if (key === null) throw new Error('no key');
      if ((await files.stat(to)) !== null) throw new Error('the target exists');
      const f = await parse(from);
      if (f === 'missing' || f === 'garbage' || f.header !== 'PLAIN') throw new Error('not a plain database');
      const content = port.tamperExport ? port.tamperExport(f.content) : f.content;
      await writeFakeEncryptedDb(files, to, key, content);
    },
  };
  return port;
}
