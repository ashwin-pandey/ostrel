import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main } from './cli';
import { tmp } from './testhelp';

async function run(...argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, (l) => out.push(l), (l) => err.push(l));
  return { code, out: out.join('\n'), err: err.join('\n') };
}

describe('ostrel-source cli', () => {
  it('prints usage with no command (exit 1) and for help (exit 0); rejects an unknown command', async () => {
    expect((await run()).code).toBe(1);
    const help = await run('help');
    expect(help.code).toBe(0);
    expect(help.out).toMatch(/fixture-serve/);
    const bad = await run('frobnicate');
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/unknown command "frobnicate"/);
  });

  it('new, test, keygen, sign, pack and index work together', async () => {
    const base = tmp();
    const dir = join(base, 'packages', 'mine');
    expect((await run('new', dir, 'com.example.mine')).code).toBe(0);

    const t = await run('test', dir);
    expect(t.code).toBe(0);
    expect(t.out).toMatch(/all methods ok/);

    const key = join(base, 'repo.key');
    const kg = await run('keygen', key);
    expect(kg.code).toBe(0);
    expect(kg.out).toMatch(/signingKey [0-9a-f]{64}/);
    expect((await run('keygen', key)).err).toMatch(/already exists/);

    const zip = join(base, 'mine.zip');
    const p = await run('pack', dir, '--out', zip);
    expect(p.out).toMatch(/^sha256 [0-9a-f]{64}$/);
    expect(existsSync(zip)).toBe(true);

    const s = await run('sign', dir, '--key', key);
    expect(s.out).toContain(p.out.replace('sha256 ', 'sha256    '));
    expect(s.out).toMatch(/signature [A-Za-z0-9+/=]+/);

    const ix = await run('index', join(base, 'packages'), '--key', key, '--out', join(base, 'out'), '--name', 'Mine');
    expect(ix.code).toBe(0);
    expect(JSON.parse(readFileSync(join(base, 'out', 'catalog.json'), 'utf8')).name).toBe('Mine');
  }, 60_000);

  it('a failing source test exits 1 and a usage mistake says what is missing', async () => {
    const base = tmp();
    const dir = join(base, 's');
    await run('new', dir, 'com.example.mine');
    await run('test', join(base, 'missing')).then((r) => expect(r.code).toBe(1));
    const r = await run('sign', dir);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/usage: sign/);
  }, 60_000);
});
