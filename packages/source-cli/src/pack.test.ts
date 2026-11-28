import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { pack } from './pack';
import { tmp } from './testhelp';

const manifest = { id: 'com.example.pk', name: 'Pk', version: 1, sdk: 1, contentWarning: 'safe', domains: ['example.invalid'], permissions: ['net'], sources: [{ key: 'en', name: 'Pk', lang: 'en' }] };

function dirWith(extra: Record<string, string> = {}): string {
  const dir = tmp();
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'index.js'), 'export default {};');
  for (const [n, c] of Object.entries(extra)) writeFileSync(join(dir, n), c);
  return dir;
}

describe('pack', () => {
  it('sha256 matches the zip bytes', () => {
    const { zip, sha256 } = pack(dirWith());
    expect(sha256).toBe(createHash('sha256').update(zip).digest('hex'));
    expect(Object.keys(unzipSync(zip)).sort()).toEqual(['index.js', 'manifest.json']);
  });

  it('is deterministic across two runs and two directories', () => {
    const a = pack(dirWith());
    const b = pack(dirWith());
    expect(Buffer.from(a.zip).equals(Buffer.from(b.zip))).toBe(true);
    expect(a.sha256).toBe(b.sha256);
  });

  it('includes icon.png when present', () => {
    expect(Object.keys(unzipSync(pack(dirWith({ 'icon.png': 'x' })).zip)).sort()).toEqual(['icon.png', 'index.js', 'manifest.json']);
  });

  it('rejects a directory with an extra file', () => {
    expect(() => pack(dirWith({ 'notes.txt': 'x' }))).toThrow(/unexpected file.*notes\.txt/);
  });

  it('rejects a nested directory too', () => {
    const dir = dirWith();
    mkdirSync(join(dir, 'fixtures'));
    expect(() => pack(dir)).toThrow(/unexpected file.*fixtures/);
  });

  it('rejects a missing index.js, a bad manifest and a missing directory with readable messages', () => {
    const noCode = tmp();
    writeFileSync(join(noCode, 'manifest.json'), JSON.stringify(manifest));
    expect(() => pack(noCode)).toThrow(/missing index\.js/);

    const badManifest = tmp();
    writeFileSync(join(badManifest, 'manifest.json'), JSON.stringify({ ...manifest, version: 0 }));
    writeFileSync(join(badManifest, 'index.js'), '');
    expect(() => pack(badManifest)).toThrow(/manifest\.json is invalid[\s\S]*version/);

    const notJson = tmp();
    writeFileSync(join(notJson, 'manifest.json'), '{nope');
    writeFileSync(join(notJson, 'index.js'), '');
    expect(() => pack(notJson)).toThrow(/not valid JSON/);

    expect(() => pack(join(tmp(), 'missing'))).toThrow(/no such directory/);
  });
});
