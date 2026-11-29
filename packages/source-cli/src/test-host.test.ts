import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostMatches } from '@ostrel/core';
import { describe, expect, it } from 'vitest';
import { newSource } from './new';
import { formatReport, testSource } from './test';
import { tmp } from './testhelp';

/** A starter source whose `getPopular` and `getMangaDetails` run `popular` and `details` (statements that use the host globals). */
function sourceWith(opts: { popular: string; details?: string; permissions?: string[]; domains?: string[]; recordings?: unknown[] }): string {
  const dir = join(tmp(), 's');
  newSource(dir, 'com.example.host');
  const mf = join(dir, 'manifest.json');
  const m = JSON.parse(readFileSync(mf, 'utf8')) as Record<string, unknown>;
  writeFileSync(mf, JSON.stringify({ ...m, permissions: opts.permissions ?? ['net'], domains: opts.domains ?? ['example.invalid'] }));
  writeFileSync(
    join(dir, 'index.ts'),
    `declare const crypto: { sha256Hex(t: string): Promise<string>; md5Hex(t: string): Promise<string>; base64Encode(t: string): Promise<string>; base64Decode(t: string): Promise<string> };
declare const storage: { get(k: string): Promise<string | null>; set(k: string, v: string): Promise<void>; remove(k: string): Promise<void> };
declare const log: { write(level: string, message: string): Promise<void> };
declare const http: { request(r: { url: string; method?: string }): Promise<{ status: number; body: string }> };
const item = { key: '/a', title: 'A' };
export default {
  async getPopular() { ${opts.popular}\n return { items: [item], hasNext: false }; },
  async search() { return { items: [item], hasNext: false }; },
  async getMangaDetails(m: { key: string; title: string }) { ${opts.details ?? ''}\n return m; },
  async getChapters() { return [{ key: '/c', name: 'C' }]; },
  async getPages() { return [{ url: 'https://example.invalid/1.png' }]; },
};
`,
  );
  writeFileSync(join(dir, 'fixtures', 'http.json'), JSON.stringify(opts.recordings ?? []));
  return dir;
}

const detail = (report: Awaited<ReturnType<typeof testSource>>, method: string) => report.results.find((r) => r.method === method);

describe('the test host: crypto', () => {
  it('sha256Hex, md5Hex, base64Encode and base64Decode give the known values, as in the app', async () => {
    const dir = sourceWith({
      popular: `
        if ((await crypto.sha256Hex('abc')) !== 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') throw new Error('sha256 differs');
        if ((await crypto.md5Hex('abc')) !== '900150983cd24fb0d6963f7d28e17f72') throw new Error('md5 differs');
        if ((await crypto.base64Encode('héllo')) !== 'aMOpbGxv') throw new Error('base64Encode differs');
        if ((await crypto.base64Decode('aMOpbGxv')) !== 'héllo') throw new Error('base64Decode differs');
        let bad = false;
        try { await crypto.base64Decode('***'); } catch { bad = true; }
        if (!bad) throw new Error('invalid base64 was accepted');`,
    });
    const report = await testSource(dir);
    expect(detail(report, 'getPopular')).toMatchObject({ status: 'ok' });
  }, 60_000);

  it('is there without any permission, like the app', async () => {
    const dir = sourceWith({ popular: "await crypto.sha256Hex('x');", permissions: [], domains: [] });
    expect(detail(await testSource(dir), 'getPopular')?.status).toBe('ok');
  }, 60_000);
});

describe('the test host: storage', () => {
  it('with the permission, set, get and remove round-trip, and the values persist across methods of one run', async () => {
    const dir = sourceWith({
      permissions: ['net', 'storage'],
      popular: `
        if ((await storage.get('k')) !== null) throw new Error('storage started non-empty');
        await storage.set('k', 'v1');
        await storage.set('gone', 'x');
        await storage.remove('gone');
        if ((await storage.get('gone')) !== null) throw new Error('remove did not remove');`,
      details: "if ((await storage.get('k')) !== 'v1') throw new Error('value did not persist to the next method');",
    });
    const report = await testSource(dir);
    expect(detail(report, 'getPopular')?.status).toBe('ok');
    expect(detail(report, 'getMangaDetails')?.status).toBe('ok');
  }, 60_000);

  it('without the permission the source is told to add it', async () => {
    const dir = sourceWith({ popular: "await storage.get('k');" });
    expect(detail(await testSource(dir), 'getPopular')?.detail).toMatch(/storage.*storage permission/s);
  }, 60_000);

  it('refuses a write over 1 MB in total, a key over 256 characters, an empty key and a value that is not a string', async () => {
    const dir = sourceWith({
      permissions: ['net', 'storage'],
      popular: `
        const fails = async (f: () => Promise<unknown>, re: RegExp) => { try { await f(); } catch (e) { if (re.test(String((e as Error).message))) return; throw e; } throw new Error('expected ' + re); };
        await fails(() => storage.set('big', 'x'.repeat(1024 * 1024)), /quota/);
        await storage.set('a', 'x'.repeat(700 * 1024));
        await fails(() => storage.set('b', 'y'.repeat(400 * 1024)), /quota/);
        await storage.set('a', 'z'.repeat(10)); // replacing a value frees its old size
        await storage.set('b', 'y'.repeat(400 * 1024));
        await fails(() => storage.set('k'.repeat(257), 'v'), /256/);
        await fails(() => storage.set('', 'v'), /1 to 256/);
        await fails(() => storage.set('n', 5 as unknown as string), /storage value/);`,
    });
    const r = detail(await testSource(dir), 'getPopular');
    expect(r?.detail ?? '').toBe('');
    expect(r?.status).toBe('ok');
  }, 60_000);
});

describe('the test host: log', () => {
  it('accepts the four levels and refuses another', async () => {
    const dir = sourceWith({
      popular: `
        for (const l of ['debug', 'info', 'warn', 'error']) await log.write(l, 'hello ' + l);
        let bad = false;
        try { await log.write('trace', 'x'); } catch { bad = true; }
        if (!bad) throw new Error('an invalid level was accepted');`,
    });
    expect(detail(await testSource(dir), 'getPopular')?.status).toBe('ok');
  }, 60_000);

  it('a failed method shows the lines the source logged, in the report', async () => {
    const dir = sourceWith({ popular: "await log.write('info', 'fetching the list'); await log.write('warn', 'odd markup'); throw new Error('boom');" });
    const report = await testSource(dir);
    const r = detail(report, 'getPopular');
    expect(r?.status).toBe('failed');
    expect(r?.log).toEqual(['info: fetching the list', 'warn: odd markup']);
    const text = formatReport(report).join('\n');
    expect(text).toMatch(/FAILED .*getPopular/);
    expect(text).toContain('info: fetching the list');
    expect(text).toContain('warn: odd markup');
  }, 60_000);

  it('a line that would pass 100 KB is dropped whole; a later smaller line still fits', async () => {
    const dir = sourceWith({
      popular: `
        await log.write('info', 'a'.repeat(60 * 1024));
        await log.write('info', 'b'.repeat(60 * 1024)); // would take the call to 120 KB: dropped
        await log.write('info', 'small');
        throw new Error('look at the log');`,
    });
    const r = detail(await testSource(dir), 'getPopular');
    expect(r?.log?.map((l) => l.length)).toEqual(['info: '.length + 60 * 1024, 'info: small'.length]);
  }, 60_000);

  it('each call has its own 100 KB (the budget is per call)', async () => {
    const dir = sourceWith({
      popular: "await log.write('info', 'a'.repeat(90 * 1024)); throw new Error('x');",
      details: "await log.write('info', 'b'.repeat(90 * 1024)); throw new Error('y');",
    });
    const report = await testSource(dir);
    expect(detail(report, 'getPopular')?.log).toHaveLength(1);
  }, 60_000);
});

describe('the test host: domains match the way the app matches them', () => {
  const HOSTS = ['example.invalid', 'sub.example.invalid', 'a.b.example.invalid', 'other.invalid', 'notexample.invalid', 'example.invalid.evil.invalid'];

  /** What `testSource` does with a request to each host, read from the error the source throws (one run per pattern). */
  async function outcomes(domains: string[]): Promise<Record<string, boolean>> {
    const popular = `
      const out: Record<string, boolean> = {};
      for (const h of ${JSON.stringify(HOSTS)}) {
        try { await http.request({ url: 'https://' + h + '/x' }); out[h] = true; }
        catch (e) { out[h] = !/not in the manifest domains|not one of/.test(String((e as Error).message)); }
      }
      throw new Error('OUTCOMES ' + JSON.stringify(out));`;
    const report = await testSource(sourceWith({ popular, domains }));
    return JSON.parse(/OUTCOMES (\{.*\})/.exec(detail(report, 'getPopular')?.detail ?? '')?.[1] ?? '{}') as Record<string, boolean>;
  }

  it.each([['example.invalid'], ['*.example.invalid'], ['other.invalid']])('%s: every host gets the same answer as core\'s hostMatches', async (pattern) => {
    const got = await outcomes([pattern]);
    const expected = Object.fromEntries(HOSTS.map((h) => [h, hostMatches(h, [pattern])]));
    expect(got).toEqual(expected);
  }, 60_000);

  it('spells out the difference: a plain name is exact, a wildcard never matches the apex', async () => {
    expect((await outcomes(['example.invalid']))['sub.example.invalid']).toBe(false);
    const wild = await outcomes(['*.example.invalid']);
    expect(wild['example.invalid']).toBe(false);
    expect(wild['sub.example.invalid']).toBe(true);
    expect(wild['a.b.example.invalid']).toBe(true);
  }, 60_000);

  it('plain http and a port other than 443 are refused, as in the app', async () => {
    const popular = `
      const out: string[] = [];
      for (const u of ['http://example.invalid/x', 'https://example.invalid:8443/x', 'https://user@example.invalid/x']) {
        try { await http.request({ url: u }); out.push('allowed'); } catch (e) { out.push(String((e as Error).message)); }
      }
      throw new Error('OUTCOMES ' + JSON.stringify(out));`;
    const report = await testSource(sourceWith({ popular }));
    const out = JSON.parse(/OUTCOMES (\[.*\])/.exec(detail(report, 'getPopular')?.detail ?? '')?.[1] ?? '[]') as string[];
    expect(out).toHaveLength(3);
    for (const message of out) expect(message).toMatch(/not a valid https address/);
  }, 60_000);
});
