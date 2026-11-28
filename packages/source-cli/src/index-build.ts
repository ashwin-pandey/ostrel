import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildRepo, type BuiltPackage } from '@ostrel/core/testing/fixtures';
import { CliError } from './errors';
import { loadKeyPair } from './keygen';
import { pack } from './pack';
import { stageSource } from './source-dir';

export type BuildIndexOptions = {
  /** A directory whose subdirectories are source directories (manifest.json, index.ts or index.js). */
  packagesDir: string;
  keyFile: string;
  outDir: string;
  name: string;
  gzip?: boolean;
  /** Extra hosts packages may be downloaded from (the index `hosts` list). */
  hosts?: string[];
};

/**
 * Builds a signed repository: every source directory is bundled, packed and signed with the key, and the catalog
 * (`catalog.json`, or `catalog.json.gz`) and the zips under `pkg/` are written to `outDir`.
 */
export async function buildIndex(opts: BuildIndexOptions): Promise<{ catalog: string; files: string[] }> {
  if (!existsSync(opts.packagesDir)) throw new CliError(`no such directory: ${opts.packagesDir}`);
  const keys = loadKeyPair(opts.keyFile);
  const dirs = readdirSync(opts.packagesDir)
    .sort()
    .map((n) => join(opts.packagesDir, n))
    .filter((d) => statSync(d).isDirectory() && existsSync(join(d, 'manifest.json')));
  if (dirs.length === 0) throw new CliError(`no source directories (with a manifest.json) in ${opts.packagesDir}`);

  const packages: BuiltPackage[] = [];
  for (const dir of dirs) {
    const staged = await stageSource(dir);
    try {
      packages.push(pack(staged.dir));
    } finally {
      staged.cleanup();
    }
  }
  const repo = buildRepo({ name: opts.name, keys, packages, hosts: opts.hosts, gzip: opts.gzip });

  const files: string[] = [];
  for (const [path, bytes] of Object.entries(repo.files)) {
    const target = join(opts.outDir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes);
    files.push(path);
  }
  return { catalog: opts.gzip ? 'catalog.json.gz' : 'catalog.json', files: files.sort() };
}
