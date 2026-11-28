import { describe, expect, it } from 'vitest';
import { SandboxError } from './errors';
import { createRunner } from './runner';
import { createSandbox } from './sandbox';
import { spawnNodeWorker } from './testing/node-worker';

describe('default export convention', () => {
  it('a function default export is called with the source key', async () => {
    const code = `export default (key) => ({ async getPopular() { return { key, n: typeof key }; } });`;
    const sb = createSandbox({ code, host: {}, sourceKey: 'fr' });
    expect(await sb.call('getPopular', [1])).toEqual({ key: 'fr', n: 'string' });
    sb.dispose();
  });

  it('the factory serves several sub-sources from one package', async () => {
    const code = `export default (key) => ({ async getPopular() { return key === 'en' ? 'English' : 'Other'; } });`;
    const en = createSandbox({ code, host: {}, sourceKey: 'en' });
    const fr = createSandbox({ code, host: {}, sourceKey: 'fr' });
    expect([await en.call('getPopular', [1]), await fr.call('getPopular', [1])]).toEqual(['English', 'Other']);
    en.dispose();
    fr.dispose();
  });

  it('an object default export is unchanged and ignores the key', async () => {
    const sb = createSandbox({ code: `export default { async getPopular() { return 'same'; } };`, host: {}, sourceKey: 'ignored' });
    expect(await sb.call('getPopular', [1])).toBe('same');
    sb.dispose();
  });

  it('a factory called without a key gets an empty string', async () => {
    const sb = createSandbox({ code: `export default (key) => ({ async getPopular() { return JSON.stringify(key); } });`, host: {} });
    expect(await sb.call('getPopular', [1])).toBe('""');
    sb.dispose();
  });

  it('a factory that throws or returns a non-object is a SandboxError with the reason', async () => {
    const throwing = createSandbox({ code: `export default () => { throw new Error('no such source'); };`, host: {}, sourceKey: 'x' });
    await expect(throwing.call('getPopular', [1])).rejects.toThrow(/no such source/);
    const wrong = createSandbox({ code: `export default () => 42;`, host: {}, sourceKey: 'x' });
    await expect(wrong.call('getPopular', [1])).rejects.toBeInstanceOf(SandboxError);
    throwing.dispose();
    wrong.dispose();
  });

  it('the key travels through the runner and a real worker', async () => {
    const runner = createRunner(() => spawnNodeWorker('normal'), { watchdogMs: 20_000 });
    const code = `export default (key) => ({ async getPopular() { return 'key:' + key; } });`;
    expect(await runner.call({ code, sourceKey: 'de', method: 'getPopular', args: [1], host: {} })).toBe('key:de');
    runner.dispose();
  });
});
