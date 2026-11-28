import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkRepo, main } from './check-no-bundled-sources';

// Strings that would trip the guard are assembled at run time so this file itself stays clean.
const INDEX_JSON = 'index' + '.json';
const REPO_JSON = 'repo' + '.json';
const URL_INDEX = `https://repo.example.invalid/${INDEX_JSON}`;
const KEY64 = 'a'.repeat(64);

const dirs: string[] = [];
function tree(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'guard-'));
  dirs.push(root);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const sourceManifest = (domains: string[]) =>
  JSON.stringify({
    id: 'com.example.s',
    name: 'S',
    version: 1,
    sdk: 1,
    contentWarning: 'safe',
    domains,
    permissions: ['net'],
    sources: [{ key: 'en', name: 'S', lang: 'en' }],
  });

const rules = (root: string, docsDir?: string) => checkRepo(root, docsDir ? { docsDir } : {}).map((v) => v.rule);

describe('checkRepo', () => {
  it('passes on a clean tree', () => {
    const root = tree({ 'packages/core/src/index.ts': 'export const x = 1;\n', 'README.md': '# Hi\n' });
    expect(checkRepo(root)).toEqual([]);
  });

  it('flags a source manifest outside the sdk examples', () => {
    const root = tree({ 'packages/foo/manifest.json': sourceManifest(['example.invalid']) });
    expect(rules(root)).toContain('no-source-manifest');
  });

  it('flags a manifest declaring kind "source" even when it has no other fields', () => {
    const root = tree({ 'apps/x/manifest.json': JSON.stringify({ kind: 'source' }) });
    expect(rules(root)).toContain('no-source-manifest');
  });

  it('allows a source manifest under packages/source-sdk/examples with example.invalid domains', () => {
    const root = tree({ 'packages/source-sdk/examples/demo/manifest.json': sourceManifest(['example.invalid', '*.cdn.example.invalid']) });
    expect(checkRepo(root)).toEqual([]);
  });

  it('flags an example manifest that uses a real-looking domain', () => {
    const root = tree({ 'packages/source-sdk/examples/demo/manifest.json': sourceManifest(['somesite.com']) });
    expect(rules(root)).toContain('example-domain-only');
  });

  it('flags a repository index URL in code, config and docs', () => {
    const root = tree({
      'packages/core/src/a.ts': `const u = '${URL_INDEX}';\n`,
      'config/x.json': JSON.stringify({ url: `https://h.example.invalid/${REPO_JSON}` }),
      'README.md': `see ${URL_INDEX}\n`,
    });
    const found = checkRepo(root).filter((v) => v.rule === 'no-repo-index-url').map((v) => v.file);
    expect(found).toEqual(expect.arrayContaining(['packages/core/src/a.ts', 'config/x.json', 'README.md']));
  });

  it('flags a migration or seed inserting into repo or source_pkg, but not runtime code', () => {
    const root = tree({
      'packages/core/src/db/migrations/0003_seed.sql': "INSERT INTO repo(url) VALUES ('x');\n",
      'packages/core/src/db/migrations/0004.sql': 'insert into source_pkg (pkg_id) values (1);\n',
      'packages/core/src/db/seed.ts': 'db.exec("INSERT INTO repo (url) VALUES (?)");\n',
      'packages/core/src/sources/repo-manager.ts': 'db.exec("INSERT INTO repo (url) VALUES (?)");\n',
    });
    const found = checkRepo(root).filter((v) => v.rule === 'no-seeded-repos').map((v) => v.file).sort();
    expect(found).toEqual([
      'packages/core/src/db/migrations/0003_seed.sql',
      'packages/core/src/db/migrations/0004.sql',
      'packages/core/src/db/seed.ts',
    ]);
  });

  it('flags a hard-coded trusted key in non-test code but allows it in tests', () => {
    const root = tree({
      'packages/core/src/trust.ts': `export const TRUSTED_SIGNING_KEY = "${KEY64}";\n`,
      'packages/core/src/trust.test.ts': `const signingKey = "${KEY64}";\n`,
    });
    const found = checkRepo(root).filter((v) => v.rule === 'no-hardcoded-trust').map((v) => v.file);
    expect(found).toEqual(['packages/core/src/trust.ts']);
  });

  it('flags apps/web or apps/server without the WEB_APP_APPROVED marker', () => {
    const web = tree({ 'apps/web/package.json': '{}' });
    const server = tree({ 'apps/server/package.json': '{}' });
    expect(rules(web)).toContain('web-app-gate');
    expect(rules(server)).toContain('web-app-gate');
  });

  it('allows apps/web when WEB_APP_APPROVED exists at the repo root', () => {
    const root = tree({ 'apps/web/package.json': '{}', WEB_APP_APPROVED: 'approved by the user\n' });
    expect(rules(root)).not.toContain('web-app-gate');
  });

  it('docs lint: flags a URL in README.md unless it is in the allowlist', () => {
    const bad = tree({ 'README.md': 'see https://somewhere.example.invalid/page\n' });
    expect(rules(bad)).toContain('docs-no-urls');
    const ok = tree({ 'README.md': 'see https://somewhere.example.invalid/page\n', '.url-allowlist': 'https://somewhere.example.invalid/page\n' });
    expect(rules(ok)).not.toContain('docs-no-urls');
  });

  it('docs lint: also checks markdown in an external docs directory, with its own allowlist', () => {
    const root = tree({ 'README.md': '# ok\n' });
    const docs = tree({ 'ARCH.md': 'link https://x.example.invalid/a\n', 'sub/B.md': 'ok\n' });
    expect(rules(root, docs)).toContain('docs-no-urls');
    const docsOk = tree({ 'ARCH.md': 'link https://x.example.invalid/a\n', '.url-allowlist': 'https://x.example.invalid/a\n' });
    expect(rules(root, docsOk)).not.toContain('docs-no-urls');
  });

  it('skips node_modules, dist and .git', () => {
    const root = tree({
      'node_modules/x/manifest.json': sourceManifest(['real.com']),
      'dist/a.js': `const u='${URL_INDEX}'`,
      '.git/config': URL_INDEX,
    });
    expect(checkRepo(root)).toEqual([]);
  });
});

describe('main', () => {
  it('returns 0 for a clean tree and 1 when there are violations', () => {
    const clean = tree({ 'README.md': '# ok\n' });
    const dirty = tree({ 'apps/web/x': '1' });
    const out: string[] = [];
    expect(main(['--root', clean, '--no-docs'], (s) => out.push(s))).toBe(0);
    expect(main(['--root', dirty, '--no-docs'], (s) => out.push(s))).toBe(1);
    expect(out.join('\n')).toContain('web-app-gate');
  });
});
