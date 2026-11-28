import { describe, expect, it } from 'vitest';
import { defineSource, type SourceFactory } from './define-source';
import type { Source } from './source';

describe('defineSource', () => {
  it('returns the very factory it was given', () => {
    const factory: SourceFactory = (key) => ({ getPopular: async () => ({ items: [{ key, title: key }], hasNext: false }) }) as unknown as Source;
    expect(defineSource(factory)).toBe(factory);
  });
});

// host.d.ts is checked by `tsc -p tsconfig.json` (see example.test.ts), which compiles examples/host-api-check.ts.
