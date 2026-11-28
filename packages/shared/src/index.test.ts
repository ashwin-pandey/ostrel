import { describe, expect, it } from 'vitest';
import { packageName } from './index';

describe('workspace smoke test', () => {
  it('shared package exposes its name', () => {
    expect(packageName).toBe('@ostrel/shared');
  });
});
