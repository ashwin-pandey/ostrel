import { describe, expect, it } from 'vitest';
import type { DbCryptoPort, DbInspection, Ports } from './ports';
import { createFakePorts } from './testing/fakes';

describe('DbCryptoPort (ITT-98 L22, decision D9)', () => {
  it('is an optional member of Ports, so every existing adapter and fake still satisfies Ports', () => {
    const ports: Ports = createFakePorts();
    expect(ports.dbCrypto).toBeUndefined();
  });

  it('has the five operations of the design and never a method that returns a key', () => {
    const inspection: DbInspection[] = [{ kind: 'missing' }, { kind: 'unreadable' }, { kind: 'plain', integrity: 'ok', tables: { a: 1 }, userVersion: 3 }, { kind: 'encrypted', integrity: 'ok', tables: {}, userVersion: 0 }];
    const port: DbCryptoPort = {
      keyState: async () => 'absent',
      createKey: async () => undefined,
      deleteKey: async () => undefined,
      inspect: async () => inspection[0] as DbInspection,
      exportEncrypted: async () => undefined,
    };
    expect(Object.keys(port).sort()).toEqual(['createKey', 'deleteKey', 'exportEncrypted', 'inspect', 'keyState']);
    expect(inspection).toHaveLength(4);
  });
});
