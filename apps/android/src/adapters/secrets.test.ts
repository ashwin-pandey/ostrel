import { describe, expect, it } from 'vitest';
import { runSecretPortContract } from '@ostrel/core/testing/contracts';
import { createIosSecrets, type SecretsPluginLike } from './secrets';

/** A plugin double that behaves like the Keychain: a missing key reads as `{ value: null }`, delete of a missing key succeeds. */
function memoryPlugin() {
  const store = new Map<string, string>();
  const calls: string[] = [];
  const plugin: SecretsPluginLike = {
    get: async ({ key }) => {
      calls.push(`get ${key}`);
      return { value: store.get(key) ?? null };
    },
    set: async ({ key, value }) => {
      calls.push(`set ${key}`);
      store.set(key, value);
    },
    delete: async ({ key }) => {
      calls.push(`delete ${key}`);
      store.delete(key);
    },
  };
  return { plugin, store, calls };
}

runSecretPortContract(async () => createIosSecrets(memoryPlugin().plugin), { describe, it, expect });

describe('createIosSecrets', () => {
  it('maps the three port methods onto the plugin', async () => {
    const { plugin, calls } = memoryPlugin();
    const s = createIosSecrets(plugin);
    await s.set('a', '1');
    await s.get('a');
    await s.delete('a');
    expect(calls).toEqual(['set a', 'get a', 'delete a']);
  });

  it('treats an undefined plugin value as a missing key', async () => {
    const s = createIosSecrets({ get: async () => ({}) as { value?: string | null }, set: async () => undefined, delete: async () => undefined });
    expect(await s.get('x')).toBeNull();
  });

  it('rejects an empty key before it reaches the plugin', async () => {
    const { plugin, calls } = memoryPlugin();
    const s = createIosSecrets(plugin);
    await expect(s.get('')).rejects.toThrow(/key/);
    await expect(s.set('', 'v')).rejects.toThrow(/key/);
    await expect(s.delete('')).rejects.toThrow(/key/);
    expect(calls).toEqual([]);
  });

  it('lets a plugin failure propagate instead of reading as a missing key', async () => {
    const s = createIosSecrets({
      get: async () => {
        throw new Error('keychain locked');
      },
      set: async () => undefined,
      delete: async () => undefined,
    });
    await expect(s.get('k')).rejects.toThrow('keychain locked');
  });
});
