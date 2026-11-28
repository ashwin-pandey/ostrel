import { describe, expect, it } from 'vitest';
import { ManifestSchema } from './manifest';

const valid = {
  id: 'com.example.mysource',
  name: 'Example',
  version: 3,
  sdk: 1,
  contentWarning: 'safe',
  domains: ['example.invalid'],
  permissions: ['net', 'storage'],
  sources: [{ key: 'en', name: 'Example', lang: 'en' }],
};

describe('ManifestSchema', () => {
  it('parses a valid manifest', () => {
    expect(ManifestSchema.parse(valid).permissions).toEqual(['net', 'storage']);
  });
  it('rejects an unknown permission', () => {
    expect(ManifestSchema.safeParse({ ...valid, permissions: ['net', 'fs'] }).success).toBe(false);
  });
  it('rejects duplicate permissions', () => {
    expect(ManifestSchema.safeParse({ ...valid, permissions: ['net', 'net'] }).success).toBe(false);
  });
  it('requires at least one sub-source', () => {
    expect(ManifestSchema.safeParse({ ...valid, sources: [] }).success).toBe(false);
  });
  it('rejects domains containing a scheme or path', () => {
    expect(ManifestSchema.safeParse({ ...valid, domains: ['https://example.invalid'] }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...valid, domains: ['example.invalid/x'] }).success).toBe(false);
  });
  it('requires contentWarning to be safe, mixed or nsfw', () => {
    expect(ManifestSchema.safeParse({ ...valid, contentWarning: undefined }).success).toBe(false);
    expect(ManifestSchema.safeParse({ ...valid, contentWarning: 'mixed' }).success).toBe(true);
  });
  it('requires net permission when domains are declared', () => {
    expect(ManifestSchema.safeParse({ ...valid, permissions: ['storage'] }).success).toBe(false);
  });
  it('ignores unknown fields', () => {
    expect(ManifestSchema.parse({ ...valid, future: 1 })).not.toHaveProperty('future');
  });
  it("rejects net permission without domains", () => {
    expect(ManifestSchema.safeParse({ ...valid, domains: [], permissions: ["net"] }).success).toBe(false);
  });
  it("rejects duplicate sub-source keys", () => {
    const dup = [{ key: "en", name: "A", lang: "en" }, { key: "en", name: "B", lang: "es" }];
    expect(ManifestSchema.safeParse({ ...valid, sources: dup }).success).toBe(false);
  });
});
