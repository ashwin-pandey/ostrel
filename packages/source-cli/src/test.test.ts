import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { newSource } from './new';
import { formatReport, testSource } from './test';
import { tmp } from './testhelp';

const exampleDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../source-sdk/examples/example-source');

function scaffold(): string {
  const dir = join(tmp(), 's');
  newSource(dir, 'com.example.scaffold');
  return dir;
}

describe('testSource', () => {
  it('runs the SDK example source and reports every method ok', async () => {
    const report = await testSource(exampleDir);
    expect(report.ok).toBe(true);
    const byMethod = Object.fromEntries(report.results.map((r) => [r.method, r.status]));
    for (const m of ['getPopular', 'search', 'getMangaDetails', 'getChapters', 'getPages']) expect(byMethod[m]).toBe('ok');
    expect(report.results.some((r) => r.status === 'failed')).toBe(false);
  }, 30_000);

  it('runs a scaffolded source against its recorded fixtures (no network)', async () => {
    const report = await testSource(scaffold());
    expect(report.results.filter((r) => r.status === 'failed')).toEqual([]);
    expect(report.results.find((r) => r.method === 'getPages')?.status).toBe('ok');
    expect(report.ok).toBe(true);
  }, 30_000);

  it('optional methods the source does not define are skipped, not failed', async () => {
    const report = await testSource(scaffold());
    expect(report.results.find((r) => r.method === 'getLatest')).toMatchObject({ status: 'skipped' });
  }, 30_000);

  it('fails with a readable message when a method returns an invalid item', async () => {
    const dir = scaffold();
    const fx = join(dir, 'fixtures', 'http.json');
    const list = JSON.parse(readFileSync(fx, 'utf8')) as { url: string; json?: { items?: { cover?: string }[] } }[];
    const popular = list.find((r) => r.url.endsWith('/api/popular?page=1'));
    popular!.json!.items![0]!.cover = 'http://example.invalid/not-https.jpg';
    writeFileSync(fx, JSON.stringify(list));
    const report = await testSource(dir);
    expect(report.ok).toBe(false);
    const failed = report.results.find((r) => r.method === 'getPopular');
    expect(failed?.status).toBe('failed');
    expect(failed?.detail).toMatch(/items\.0\.coverUrl/);
    expect(formatReport(report).join('\n')).toMatch(/FAILED .*getPopular/);
  }, 30_000);

  it('a request with no recording fails the method and names the missing url', async () => {
    const dir = scaffold();
    writeFileSync(join(dir, 'fixtures', 'http.json'), '[]');
    const report = await testSource(dir);
    expect(report.ok).toBe(false);
    expect(report.results.find((r) => r.method === 'getPopular')?.detail).toMatch(/no recorded response for GET https:\/\/example\.invalid\/api\/popular\?page=1/);
  }, 30_000);

  it('refuses a request outside the manifest domains even when recorded', async () => {
    const dir = scaffold();
    const mf = join(dir, 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8')) as { domains: string[] };
    m.domains = ['other.example.invalid'];
    writeFileSync(mf, JSON.stringify(m));
    const report = await testSource(dir);
    expect(report.results.find((r) => r.method === 'getPopular')?.detail).toMatch(/not in the manifest domains/);
  }, 30_000);

  it('a missing manifest is a readable error', async () => {
    const dir = tmp();
    mkdirSync(dirname(join(dir, 'x')), { recursive: true });
    await expect(testSource(dir)).rejects.toThrow(/manifest\.json is invalid/);
  });

  it('an HTML source that uses the html global is run, parsed and validated against recorded pages', async () => {
    const dir = await htmlSourceDir();
    const report = await testSource(dir);
    expect(report.results.filter((r) => r.status === 'failed')).toEqual([]);
    const byMethod = Object.fromEntries(report.results.map((r) => [r.method, r.status]));
    for (const m of ['getPopular', 'getLatest', 'search', 'getFilters', 'getMangaDetails', 'getChapters', 'getPages', 'settings']) expect(byMethod[m], m).toBe('ok');
    expect(report.ok).toBe(true);
  }, 60_000);

  it('a source that uses a global the sandbox does not provide gets a message that says what to do', async () => {
    const dir = join(tmp(), 'g');
    newSource(dir, 'com.example.globals');
    const idx = join(dir, 'index.ts');
    writeFileSync(idx, readFileSync(idx, 'utf8').replace("return toPage(await getJson<ApiList>('/api/popular?page=' + page));", "await fetch('x'); return toPage(await getJson<ApiList>('/api/popular?page=' + page));").replace("declare const http", "declare const fetch: (u: string) => Promise<unknown>;\ndeclare const http"));
    const report = await testSource(dir);
    const failed = report.results.find((r) => r.method === 'getPopular');
    expect(failed?.status).toBe('failed');
    expect(failed?.detail).toMatch(/fetch/);
    expect(failed?.detail).toMatch(/not available in the sandbox/);
    expect(failed?.detail).toMatch(/http\.request/);
  }, 60_000);

  it('a source that uses http without the net permission is told to add the permission', async () => {
    const dir = scaffold();
    const mf = join(dir, 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8')) as { permissions: string[]; domains: string[] };
    writeFileSync(mf, JSON.stringify({ ...m, permissions: [], domains: [] }));
    const report = await testSource(dir);
    expect(report.results.find((r) => r.method === 'getPopular')?.detail).toMatch(/http.*net permission/s);
  }, 60_000);
});

/** The SDK's HTML example, copied out with fixtures recorded from its fake site (no network, no real site). */
async function htmlSourceDir(): Promise<string> {
  const here = dirname(fileURLToPath(import.meta.url));
  const example = resolve(here, '../../source-sdk/examples/example-http-source');
  const dir = join(tmp(), 'html');
  cpSync(example, dir, { recursive: true, filter: (p) => !p.endsWith('fixture-site.ts') });
  const entry = join(dir, 'index.ts');
  // the example imports the SDK by a relative path; point it at the SDK's real location from the copy
  writeFileSync(entry, readFileSync(entry, 'utf8').replaceAll("'../../src/", `'${resolve(here, '../../source-sdk/src')}/`));
  const site = (await import(pathToFileURL(join(example, 'fixture-site.ts')).href)) as { createFixtureSite(): { handle(r: { method: string; pathAndQuery: string; headers: Record<string, string> }): Promise<{ status: number; body: Uint8Array }> } };
  const fixture = site.createFixtureSite();
  const paths = ['/popular?page=1', '/latest?page=1', '/search?q=&page=1&src=en', '/series/one', '/series/one/chapters', '/series/one/ch-3'];
  const recorded = [];
  for (const p of paths) {
    const r = await fixture.handle({ method: 'GET', pathAndQuery: p, headers: {} });
    recorded.push({ url: `https://fixture.example.invalid${p}`, status: r.status, body: new TextDecoder().decode(r.body) });
  }
  mkdirSync(join(dir, 'fixtures'), { recursive: true });
  writeFileSync(join(dir, 'fixtures', 'http.json'), JSON.stringify(recorded));
  return dir;
}
