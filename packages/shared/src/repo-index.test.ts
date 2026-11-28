import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { bytesToBase64, fingerprint } from './fingerprint';
import { parseRepoIndex, RepoIndexError } from './repo-index';

const PUBLIC_KEY = new Uint8Array(32).fill(7);
const enc = (v: unknown) => new TextEncoder().encode(JSON.stringify(v));

function validIndex(overrides: Record<string, unknown> = {}) {
  return {
    schema: 1,
    name: 'My Repo',
    publicKey: bytesToBase64(PUBLIC_KEY),
    signingKey: fingerprint(PUBLIC_KEY),
    sources: [
      {
        id: 'com.example.mysource',
        name: 'Example',
        version: 3,
        sdk: 1,
        package: 'packages/com.example.mysource-v3.zip',
        sha256: 'a'.repeat(64),
        domains: ['example.invalid', '*.cdn.example.invalid'],
        contentWarning: 'safe',
        signature: bytesToBase64(new Uint8Array(64).fill(1)),
        sources: [{ key: 'en', name: 'Example', lang: 'en' }],
      },
    ],
    ...overrides,
  };
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    return e instanceof RepoIndexError ? e.code : `other:${String(e)}`;
  }
  return undefined;
}

describe('parseRepoIndex', () => {
  it('parses a minimal valid index', () => {
    const idx = parseRepoIndex(enc(validIndex()));
    expect(idx.name).toBe('My Repo');
    expect(idx.sources).toHaveLength(1);
    expect(idx.sources[0]?.contentWarning).toBe('safe');
    expect(idx.sources[0]?.sources[0]?.key).toBe('en');
  });

  it('accepts an index with zero sources', () => {
    expect(parseRepoIndex(enc(validIndex({ sources: [] }))).sources).toEqual([]);
  });

  it('rejects schema 2 with UNSUPPORTED_SCHEMA', () => {
    expect(codeOf(() => parseRepoIndex(enc(validIndex({ schema: 2 }))))).toBe('UNSUPPORTED_SCHEMA');
  });

  it('rejects a missing schema field with INVALID', () => {
    const noSchema: Record<string, unknown> = validIndex();
    delete noSchema.schema;
    expect(codeOf(() => parseRepoIndex(enc(noSchema)))).toBe('INVALID');
  });

  it('ignores unknown fields at every level', () => {
    const v = validIndex({ futureThing: { a: 1 } });
    (v.sources[0] as Record<string, unknown>).extra = 'x';
    const idx = parseRepoIndex(enc(v));
    expect(idx).not.toHaveProperty('futureThing');
    expect(idx.sources[0]).not.toHaveProperty('extra');
  });

  it('parses gzip-compressed bytes (magic 1f 8b)', () => {
    const gz = gzipSync(enc(validIndex()));
    expect(gz[0]).toBe(0x1f);
    expect(gz[1]).toBe(0x8b);
    expect(parseRepoIndex(gz).name).toBe('My Repo');
  });

  it('rejects a gzip bomb (over 5 MB decompressed) with TOO_LARGE', () => {
    const bomb = gzipSync(new Uint8Array(6 * 1024 * 1024).fill(0x20));
    expect(bomb.length).toBeLessThan(20_000);
    expect(codeOf(() => parseRepoIndex(bomb))).toBe('TOO_LARGE');
  });

  it('rejects invalid JSON with BAD_JSON', () => {
    expect(codeOf(() => parseRepoIndex(new TextEncoder().encode('{not json')))).toBe('BAD_JSON');
  });

  it('rejects a signingKey that is not the fingerprint of publicKey with BAD_KEY', () => {
    const v = validIndex({ signingKey: 'b'.repeat(64) });
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('BAD_KEY');
  });

  it('rejects a publicKey that is not 32 bytes with BAD_KEY', () => {
    const short = new Uint8Array(16).fill(7);
    const v = validIndex({ publicKey: bytesToBase64(short), signingKey: fingerprint(short) });
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('BAD_KEY');
  });

  it.each(['https://example.invalid', 'example.invalid/path', 'example.invalid:8443', 'user@example.invalid', 'EXAMPLE.invalid', '127.0.0.1', 'localhost', ''])(
    'rejects source domain %j',
    (bad) => {
      const v = validIndex();
      (v.sources[0] as Record<string, unknown>).domains = [bad];
      expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('INVALID');
    },
  );

  it('rejects an unknown contentWarning', () => {
    const v = validIndex();
    (v.sources[0] as Record<string, unknown>).contentWarning = 'adult';
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('INVALID');
  });

  it('rejects a sha256 that is not 64 hex characters', () => {
    const v = validIndex();
    (v.sources[0] as Record<string, unknown>).sha256 = 'xyz';
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('INVALID');
  });

  it('rejects a non-positive or non-integer version', () => {
    for (const bad of [0, -1, 1.5]) {
      const v = validIndex();
      (v.sources[0] as Record<string, unknown>).version = bad;
      expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('INVALID');
    }
  });

  it('validates the optional hosts allowlist as domains', () => {
    expect(parseRepoIndex(enc(validIndex({ hosts: ['downloads.example.invalid'] }))).hosts).toEqual(['downloads.example.invalid']);
    expect(codeOf(() => parseRepoIndex(enc(validIndex({ hosts: ['https://x.invalid'] }))))).toBe('INVALID');
  });

  it('requires at least one sub-source per package', () => {
    const v = validIndex();
    (v.sources[0] as Record<string, unknown>).sources = [];
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe('INVALID');
  });
  it("rejects a signature that is not 64 bytes", () => {
    const v = validIndex();
    (v.sources[0] as Record<string, unknown>).signature = bytesToBase64(new Uint8Array(10));
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe("INVALID");
  });

  it("rejects duplicate sub-source keys in one package", () => {
    const v = validIndex();
    (v.sources[0] as Record<string, unknown>).sources = [{ key: "en", name: "A", lang: "en" }, { key: "en", name: "B", lang: "es" }];
    expect(codeOf(() => parseRepoIndex(enc(v)))).toBe("INVALID");
  });
});
