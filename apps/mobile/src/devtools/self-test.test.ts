import { createFakeDb, createFakeFiles, createFakeSecrets } from '@ostrel/core/testing';
import { startFixtureServer } from '@ostrel/core/testing/fixture-server';
import { describe, expect, it } from 'vitest';
import { runSelfTest, summarize } from './self-test';

describe('runSelfTest', () => {
  it('runs the database contract suite against the given factory and reports every test', async () => {
    const results = await runSelfTest({ makeDb: async () => createFakeDb() });
    expect(results.length).toBeGreaterThan(8);
    expect(results.every((r) => r.suite.startsWith('DbPort contract'))).toBe(true); // no file factory: no file suite
    const failed = results.filter((r) => !r.ok);
    expect(failed).toEqual([]);
  });

  it('also runs the secret suite when a secret store factory is given', async () => {
    const results = await runSelfTest({ makeDb: async () => createFakeDb(), makeSecrets: async () => createFakeSecrets() });
    const secret = results.filter((r) => r.suite.startsWith('SecretPort contract'));
    expect(secret.length).toBeGreaterThanOrEqual(6);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it('runs the file contract suite too when a file factory is given', async () => {
    const results = await runSelfTest({ makeDb: async () => createFakeDb(), makeFiles: async () => createFakeFiles() });
    expect(results.some((r) => r.suite.startsWith('FilePort contract'))).toBe(true);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  });

  it('adds the network suite only when an http factory and fixture env are given', async () => {
    const without = await runSelfTest({ makeDb: async () => createFakeDb() });
    expect(without.some((r) => r.suite.startsWith('HttpPort contract'))).toBe(false);
    const server = await startFixtureServer({});
    try {
      const results = await runSelfTest({
        makeDb: async () => createFakeDb(),
        http: {
          make: async () => ({ request: async () => ({ status: 200, headers: {}, body: new Uint8Array() }) }),
          env: { fixtureHostname: 'fixture.example.invalid', fixtureIp: '127.0.0.1', fixturePort: server.port },
        },
      });
      expect(results.some((r) => r.suite.startsWith('HttpPort contract'))).toBe(true); // a fake that does nothing fails them, but they run
    } finally {
      await server.close();
    }
  });

  it('reports a failing adapter as failures, not as a crash', async () => {
    const broken = createFakeDb();
    const results = await runSelfTest({
      makeDb: async () => ({
        ...broken,
        // a transaction that never rolls back would break the contract
        transaction: async (fn) => fn({ exec: broken.exec, query: broken.query, transaction: broken.transaction }),
      }),
    });
    expect(results.some((r) => !r.ok)).toBe(true);
  });

  it('summarize counts passes and failures and names the failed tests', () => {
    const s = summarize([
      { suite: 'A', test: 'one', ok: true },
      { suite: 'A', test: 'two', ok: false, error: 'bad' },
    ]);
    expect(s).toEqual({ total: 2, passed: 1, failed: 1, failures: ['A > two: bad'] });
  });
});
