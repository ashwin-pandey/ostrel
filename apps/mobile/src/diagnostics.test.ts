import { describe, expect, it } from 'vitest';
import { createFakeFiles } from '@ostrel/core/testing';
import { createStubCore } from '@ostrel/core';
import { createErrorLog, instrumentCore, LOG_PATH } from './diagnostics';

const log = () => {
  const files = createFakeFiles();
  return { files, log: createErrorLog(files, () => new Date('2026-11-29T00:00:00Z')) };
};
const text = async (files: ReturnType<typeof createFakeFiles>) => new TextDecoder().decode(await files.read(LOG_PATH));

describe('error log', () => {
  it('records the call, error name and message with the time', async () => {
    const { files, log: l } = log();
    await l.record('sources.install', new TypeError('bad zip'));
    expect(await text(files)).toBe('2026-11-29T00:00:00.000Z sources.install TypeError: bad zip\n');
  });

  it('removes web addresses from messages', async () => {
    const { files, log: l } = log();
    await l.record('repos.add', new Error('failed https://example.invalid/x?y=1 now'));
    const t = await text(files);
    expect(t).not.toMatch(/https?:\/\//);
    expect(t).toContain('[address removed]');
  });

  it('keeps only the newest lines when it grows past the limit', async () => {
    const { files, log: l } = log();
    for (let i = 0; i < 300; i++) await l.record('a.b', new Error(`n${i}`));
    const lines = (await text(files)).trim().split('\n');
    expect(lines.length).toBeLessThanOrEqual(200);
    expect(lines.at(-1)).toContain('n299');
  });

  it('never throws when the log itself cannot be written', async () => {
    const { files, log: l } = log();
    files.write = async () => {
      throw new Error('disk full');
    };
    await expect(l.record('a.b', new Error('x'))).resolves.toBeUndefined();
  });
});

describe('instrumentCore', () => {
  it('logs a rejected call and still rejects with the same error', async () => {
    const { files, log: l } = log();
    const boom = new Error('boom');
    const core = instrumentCore(createStubCore({ repos: { list: async () => { throw boom; } } }), l);
    await expect(core.repos.list()).rejects.toBe(boom);
    expect(await text(files)).toContain('repos.list Error: boom');
  });

  it('passes results and synchronous throws through untouched', async () => {
    const { l } = { l: log().log };
    const core = instrumentCore(createStubCore({ repos: { list: async () => [] } }), l);
    expect(await core.repos.list()).toEqual([]);
    expect(() => core.repos.remove(1)).toThrow();
  });
});
