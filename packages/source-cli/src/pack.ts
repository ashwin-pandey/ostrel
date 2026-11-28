import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ManifestSchema } from '@ostrel/shared';
import { buildPackage, type BuiltPackage } from '@ostrel/core/testing/fixtures';
import { CliError } from './errors';

const ALLOWED = new Set(['manifest.json', 'index.js', 'icon.png']);

/**
 * Packs a built package directory into a deterministic zip (fixed time, sorted entries). The directory must hold
 * exactly `manifest.json`, `index.js` and optionally `icon.png`; anything else is refused.
 */
export function pack(dir: string): BuiltPackage {
  if (!existsSync(dir)) throw new CliError(`no such directory: ${dir}`);
  const extra = readdirSync(dir).filter((n) => !ALLOWED.has(n));
  if (extra.length > 0) throw new CliError(`unexpected file in the package directory: ${extra.sort().join(', ')} (only manifest.json, index.js and icon.png are allowed)`);
  for (const required of ['manifest.json', 'index.js']) {
    if (!existsSync(join(dir, required))) throw new CliError(`missing ${required} in ${dir}`);
  }

  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new CliError('manifest.json is not valid JSON');
  }
  const parsed = ManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    throw new CliError(`manifest.json is invalid:\n${parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n')}`);
  }
  const icon = existsSync(join(dir, 'icon.png')) ? new Uint8Array(readFileSync(join(dir, 'icon.png'))) : undefined;
  return buildPackage({ manifest: manifest as object, code: readFileSync(join(dir, 'index.js'), 'utf8'), icon });
}
