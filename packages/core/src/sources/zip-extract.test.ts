import { describe, expect, it } from 'vitest';
import { buildZip } from '../testing/fixtures';
import { PackageError } from './errors';
import { extractPackage } from './zip-extract';

const MANIFEST = '{"id":"com.example.x"}';
const ok = (extra: Record<string, Uint8Array | string> = {}) => ({ 'manifest.json': MANIFEST, 'index.js': 'var __ostrel={};', ...extra });
const MB = 1024 * 1024;

async function codeOf(zip: Uint8Array): Promise<string> {
  try {
    await extractPackage(zip);
  } catch (e) {
    expect(e).toBeInstanceOf(PackageError);
    return (e as PackageError).code;
  }
  return 'none';
}

describe('extractPackage', () => {
  it('extracts the three allowed files', async () => {
    const out = await extractPackage(buildZip(ok({ 'icon.png': new Uint8Array([137, 80, 78, 71]) })));
    expect(new TextDecoder().decode(out.manifest)).toBe(MANIFEST);
    expect(new TextDecoder().decode(out.code)).toBe('var __ostrel={};');
    expect(Array.from(out.icon ?? [])).toEqual([137, 80, 78, 71]);
  });

  it('icon is optional', async () => {
    expect((await extractPackage(buildZip(ok()))).icon).toBeUndefined();
  });

  it('rejects a name outside manifest.json, index.js, icon.png', async () => {
    expect(await codeOf(buildZip(ok({ 'extra.txt': 'x' })))).toBe('BAD_NAME');
    expect(await codeOf(buildZip(ok({ 'sub/index.js': 'x' })))).toBe('BAD_NAME');
  });

  it('rejects ../evil, an absolute path and a backslash name', async () => {
    for (const name of ['../evil', '/abs/index.js', 'a\\index.js', '..\\evil', './index.js']) {
      expect(await codeOf(buildZip(ok({ [name]: 'x' }))), name).toBe('BAD_NAME');
    }
  });

  it('rejects duplicate and case-colliding names (Index.js vs index.js)', async () => {
    expect(await codeOf(buildZip(ok({ 'Index.js': 'x' })))).toBe('BAD_NAME');
    expect(await codeOf(buildZip(ok({ 'MANIFEST.JSON': 'x' })))).toBe('BAD_NAME');
  });

  it('rejects 201 entries', async () => {
    const files: Record<string, string> = { 'manifest.json': MANIFEST, 'index.js': 'x' };
    for (let i = 0; i < 199; i++) files[`f${i}`] = 'x';
    expect(Object.keys(files).length).toBe(201);
    expect(await codeOf(buildZip(files))).toBe('TOO_MANY_ENTRIES');
  });

  it('rejects a zip expanding past 20 MB', async () => {
    const zip = buildZip(ok({ 'icon.png': new Uint8Array(21 * MB) }));
    expect(zip.length).toBeLessThan(MB);
    expect(await codeOf(zip)).toBe('TOO_BIG');
  });

  it('rejects a zip whose declared size is smaller than the real size mid-stream (lieAboutSize)', async () => {
    const zip = buildZip(ok({ 'icon.png': new Uint8Array(21 * MB) }), { lieAboutSize: 100 });
    expect(await codeOf(zip)).toBe('TOO_BIG');
    expect(await codeOf(buildZip({ 'manifest.json': MANIFEST, 'index.js': 'a'.repeat(3 * MB) }, { lieAboutSize: 50 }))).toBe('CODE_TOO_BIG');
  });

  it('rejects index.js over 2 MB', async () => {
    expect(await codeOf(buildZip({ 'manifest.json': MANIFEST, 'index.js': 'a'.repeat(2 * MB + 1) }))).toBe('CODE_TOO_BIG');
    expect((await extractPackage(buildZip({ 'manifest.json': MANIFEST, 'index.js': 'a'.repeat(2 * MB) }))).code.length).toBe(2 * MB);
  });

  it('rejects a package without manifest.json or without index.js', async () => {
    expect(await codeOf(buildZip({ 'index.js': 'x' }))).toBe('MISSING_FILE');
    expect(await codeOf(buildZip({ 'manifest.json': MANIFEST }))).toBe('MISSING_FILE');
  });

  it('rejects bytes that are not a zip with NOT_ZIP', async () => {
    expect(await codeOf(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBe('NOT_ZIP');
    expect(await codeOf(new Uint8Array())).toBe('NOT_ZIP');
    const good = buildZip(ok());
    expect(await codeOf(good.slice(0, good.length - 30))).toBe('NOT_ZIP');
  });

  it('an HTML body served as the package is rejected with NOT_ZIP', async () => {
    expect(await codeOf(new TextEncoder().encode('<!doctype html><html><body>502 Bad Gateway</body></html>'))).toBe('NOT_ZIP');
  });
});
