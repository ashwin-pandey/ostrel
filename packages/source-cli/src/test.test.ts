import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
});
