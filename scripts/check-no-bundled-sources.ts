// Guardrail: Ostrel ships no sources, no default repository, no hard-coded trust, and no web app until approved.
// Usage: tsx scripts/check-no-bundled-sources.ts [--root <dir>] [--docs <dir>] [--no-docs]
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export type Violation = { rule: string; file: string; detail: string };
export type CheckOptions = { docsDir?: string };

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.pnpm-store']);
const SKIP_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']);
const TEXT_EXT = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yml', '.yaml', '.sql', '.swift', '.kt', '.html', '.css', '.txt', '.sh', '.xml', '.plist', '.toml']);
const EXAMPLES_PREFIX = 'packages/source-sdk/examples/';

type FileEntry = { rel: string; abs: string };

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i).toLowerCase();
}

function walk(root: string): FileEntry[] {
  const out: FileEntry[] = [];
  const visit = (dir: string, relDir: string) => {
    for (const name of readdirSync(dir)) {
      const abs = join(dir, name);
      const rel = relDir ? `${relDir}/${name}` : name;
      const st = lstatSync(abs);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name)) visit(abs, rel);
      } else if (st.isFile() && !SKIP_FILES.has(name)) {
        out.push({ rel, abs });
      }
    }
  };
  visit(root, '');
  return out;
}

const isTestFile = (rel: string) => /\.test\.[cm]?[jt]sx?$/.test(rel) || /(^|\/)(__fixtures__|testing|test)\//.test(rel);

const isExampleDomain = (d: string) => {
  const host = d.startsWith('*.') ? d.slice(2) : d;
  return host === 'example.invalid' || host.endsWith('.example.invalid');
};

function isSourceManifest(json: unknown): boolean {
  if (typeof json !== 'object' || json === null) return false;
  const o = json as Record<string, unknown>;
  return o.kind === 'source' || (Array.isArray(o.sources) && Array.isArray(o.permissions) && typeof o.sdk === 'number');
}

const REPO_INDEX_URL = /https?:\/\/[^\s"'<>)\]]*\/(?:index(?:\.min)?|repo)\.json\b/i;
const SEED_INSERT = /\binsert\s+(?:or\s+\w+\s+)?into\s+["`[]?(?:repo|source_pkg)\b|\.insert\(\s*(?:repo|sourcePkg|source_pkg)\b/i;
const HARDCODED_TRUST = /(?:key|signature|fingerprint|trusted)\w*["']?\s*[:=]\s*["'][0-9a-f]{64}["']/i;
const URL_RE = /https?:\/\/[^\s)>\]"'`]+/g;

function loadAllowlist(dir: string): string[] {
  const p = join(dir, '.url-allowlist');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'));
}

const allowed = (url: string, list: string[]) => list.some((a) => (a.endsWith('*') ? url.startsWith(a.slice(0, -1)) : url === a));

function lintMarkdown(files: FileEntry[], allowDir: string, label: (rel: string) => string): Violation[] {
  const list = loadAllowlist(allowDir);
  const out: Violation[] = [];
  for (const f of files) {
    const seen = new Set<string>();
    for (const m of readFileSync(f.abs, 'utf8').matchAll(URL_RE)) {
      const url = m[0].replace(/[.,;:]+$/, '');
      if (seen.has(url) || allowed(url, list)) continue;
      seen.add(url);
      out.push({ rule: 'docs-no-urls', file: label(f.rel), detail: url });
    }
  }
  return out;
}

export function checkRepo(rootDir: string, opts: CheckOptions = {}): Violation[] {
  const root = resolve(rootDir);
  const violations: Violation[] = [];
  const files = walk(root);

  for (const f of files) {
    const text = TEXT_EXT.has(extOf(f.rel)) ? readFileSync(f.abs, 'utf8') : undefined;
    if (text === undefined) continue;

    // 1 + 2: source manifests exist only as SDK examples, and examples use example.invalid only
    if (basename(f.rel) === 'manifest.json') {
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      if (isSourceManifest(json)) {
        if (!f.rel.startsWith(EXAMPLES_PREFIX)) {
          violations.push({ rule: 'no-source-manifest', file: f.rel, detail: 'a source package manifest exists outside packages/source-sdk/examples/' });
        } else {
          const domains = (json as { domains?: unknown }).domains;
          const bad = Array.isArray(domains) ? domains.filter((d) => typeof d !== 'string' || !isExampleDomain(d)) : [];
          if (bad.length > 0) violations.push({ rule: 'example-domain-only', file: f.rel, detail: `example domains must be example.invalid, found ${bad.join(', ')}` });
        }
      }
    }

    // 3: no repository index URLs anywhere
    if (REPO_INDEX_URL.test(text)) {
      violations.push({ rule: 'no-repo-index-url', file: f.rel, detail: 'contains a repository index URL' });
    }

    const isTest = isTestFile(f.rel);

    // 4: migrations and seeds never insert repos or sources
    const isMigrationOrSeed = /(^|\/)migrations?\//.test(f.rel) || /seed/i.test(basename(f.rel));
    if (!isTest && isMigrationOrSeed && ['.sql', '.ts', '.js', '.mjs'].includes(extOf(f.rel)) && SEED_INSERT.test(text)) {
      violations.push({ rule: 'no-seeded-repos', file: f.rel, detail: 'a migration or seed inserts into repo or source_pkg' });
    }

    // 5: no hard-coded trusted keys in non-test code or config
    if (!isTest && extOf(f.rel) !== '.md' && HARDCODED_TRUST.test(text)) {
      violations.push({ rule: 'no-hardcoded-trust', file: f.rel, detail: 'a 64-hex key or fingerprint is assigned in code' });
    }
  }

  // 6: the web app stays out until the user approves it
  const approved = existsSync(join(root, 'WEB_APP_APPROVED'));
  for (const dir of ['apps/web', 'apps/server']) {
    if (!approved && existsSync(join(root, dir))) {
      violations.push({ rule: 'web-app-gate', file: dir, detail: 'present without WEB_APP_APPROVED at the repository root' });
    }
  }

  // 7: docs lint: no URLs in README or docs markdown unless allowlisted
  const rootMd = files.filter((f) => f.rel === 'README.md' || (f.rel.startsWith('docs/') && extOf(f.rel) === '.md'));
  violations.push(...lintMarkdown(rootMd, root, (rel) => rel));
  if (opts.docsDir && existsSync(opts.docsDir)) {
    const docsRoot = resolve(opts.docsDir);
    const docMd = walk(docsRoot).filter((f) => extOf(f.rel) === '.md');
    violations.push(...lintMarkdown(docMd, docsRoot, (rel) => `docs:${rel}`));
  }

  return violations;
}

export function main(argv: string[], write: (line: string) => void): number {
  let root = process.cwd();
  let docsDir: string | undefined;
  let noDocs = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--root') root = resolve(argv[++i] ?? '.');
    else if (argv[i] === '--docs') docsDir = resolve(argv[++i] ?? '.');
    else if (argv[i] === '--no-docs') noDocs = true;
  }
  if (!noDocs && !docsDir) {
    const sibling = resolve(root, '..', 'docs');
    if (existsSync(sibling)) docsDir = sibling;
  }
  const violations = checkRepo(root, docsDir ? { docsDir } : {});
  for (const v of violations) write(`${v.rule}  ${v.file}  ${v.detail}`);
  write(violations.length === 0 ? 'guard: ok' : `guard: ${violations.length} violation(s)`);
  return violations.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.argv.slice(2), (l) => console.log(l)));
}
