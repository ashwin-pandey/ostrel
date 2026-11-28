import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = dirname(fileURLToPath(import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return name === 'testing' ? [] : sourceFiles(full);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [full] : [];
  });
}

const FORBIDDEN: [string, RegExp][] = [
  ['node: import', /from\s+['"]node:/],
  ['bare Node module import', /from\s+['"](?:fs|path|os|crypto|child_process|stream|http|https|net|zlib)['"]/],
  ['require()', /\brequire\(/],
  ['Capacitor import', /@capacitor/],
  ['DOM or browser global', /\b(?:window|document|localStorage|sessionStorage|navigator|indexedDB|XMLHttpRequest)\b/],
  ['Node global', /\b(?:Buffer|process\.)/],
];

describe('platform-free core', () => {
  it('has no imports of Node, Capacitor or DOM globals outside testing/', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = readFileSync(file, 'utf8');
      for (const [label, re] of FORBIDDEN) if (re.test(text)) offenders.push(`${relative(SRC, file)}: ${label}`);
    }
    expect(offenders).toEqual([]);
  });
});
