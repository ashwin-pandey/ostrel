import { describe, expect, it } from 'vitest';
import { READING_MODES, ReadingModeSchema } from './source-types';

describe('ReadingMode', () => {
  it('has the four modes', () => {
    expect([...READING_MODES]).toEqual(['paged-ltr', 'paged-rtl', 'vertical', 'webtoon']);
  });
  it('accepts a known mode and rejects an unknown one', () => {
    expect(ReadingModeSchema.safeParse('webtoon').success).toBe(true);
    expect(ReadingModeSchema.safeParse('scroll').success).toBe(false);
  });
});
