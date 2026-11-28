import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleModule } from './bundle';
import { CliError } from './errors';

export type Staged = { dir: string; cleanup(): void };

/**
 * Turns an author's source directory (manifest.json, index.ts or index.js, optional icon.png, fixtures/) into the
 * exact file set a package holds, in a temporary directory. `pack` then sees only what ships.
 */
export async function stageSource(srcDir: string): Promise<Staged> {
  if (!existsSync(join(srcDir, 'manifest.json'))) throw new CliError(`no manifest.json in ${srcDir}`);
  const entry = ['index.ts', 'index.js'].map((n) => join(srcDir, n)).find((p) => existsSync(p));
  if (!entry) throw new CliError(`no index.ts or index.js in ${srcDir}`);
  const code = await bundleModule(entry);

  const dir = mkdtempSync(join(tmpdir(), 'ostrel-stage-'));
  try {
    copyFileSync(join(srcDir, 'manifest.json'), join(dir, 'manifest.json'));
    writeFileSync(join(dir, 'index.js'), code);
    if (existsSync(join(srcDir, 'icon.png'))) copyFileSync(join(srcDir, 'icon.png'), join(dir, 'icon.png'));
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}
