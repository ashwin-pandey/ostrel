import type { SecretPort } from '../../ports';
import type { TestApi } from './test-api';

/** Behaviour every SecretPort must have. `make` returns a fresh, empty store. */
export function runSecretPortContract(make: () => Promise<SecretPort>, t: TestApi): void {
  const { describe, it, expect } = t;

  describe('SecretPort contract', () => {
    it('set then get returns the value', async () => {
      const s = await make();
      await s.set('k', 'v');
      expect(await s.get('k')).toBe('v');
    });

    it('get of a missing key is null', async () => {
      const s = await make();
      expect(await s.get('missing')).toBeNull();
    });

    it('set overwrites an existing value', async () => {
      const s = await make();
      await s.set('k', 'one');
      await s.set('k', 'two');
      expect(await s.get('k')).toBe('two');
    });

    it('delete then get is null, and deleting a missing key is not an error', async () => {
      const s = await make();
      await s.set('k', 'v');
      await s.delete('k');
      expect(await s.get('k')).toBeNull();
      await s.delete('k');
    });

    it('keeps unicode and long values intact', async () => {
      const s = await make();
      const value = 'naïve – 漫画 – ' + 'x'.repeat(4096);
      await s.set('u', value);
      expect(await s.get('u')).toBe(value);
    });

    it('keeps different keys independent', async () => {
      const s = await make();
      await s.set('a', '1');
      await s.set('b', '2');
      await s.delete('a');
      expect(await s.get('a')).toBeNull();
      expect(await s.get('b')).toBe('2');
    });
  });
}
