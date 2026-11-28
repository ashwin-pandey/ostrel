import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bundleModule } from './bundle';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('bundleModule format', () => {
  it('emits an ES module with a default export, never an IIFE or __ostrel global (what the sandbox loads)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ostrel-bundle-'));
    dirs.push(dir);
    writeFileSync(join(dir, 'index.ts'), 'const source = { id: "x" };\nexport default source;\n');
    const code = await bundleModule(join(dir, 'index.ts'));
    expect(code).toMatch(/export\s*\{[^}]*as default[^}]*\}|export default/);
    expect(code).not.toContain('__ostrel');
    expect(code.trimStart().startsWith('(()=>') || code.trimStart().startsWith('(function')).toBe(false);
  });
});
