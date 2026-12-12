import { registerPlugin } from '@capacitor/core';
import type { SecretPort } from '@ostrel/core';

/** The native Keychain plugin's surface (SecretsPlugin.swift). A missing key reads as `{ value: null }`. */
export type SecretsPluginLike = {
  get(options: { key: string }): Promise<{ value?: string | null }>;
  set(options: { key: string; value: string }): Promise<void>;
  delete(options: { key: string }): Promise<void>;
};

function checkKey(key: string): void {
  if (key.length === 0) throw new Error('secret key must not be empty');
}

/** SecretPort over the iOS Keychain. Failures propagate: a locked or broken Keychain must never read as "no secret". */
export function createIosSecrets(plugin: SecretsPluginLike = registerPlugin<SecretsPluginLike>('Secrets')): SecretPort {
  return {
    async get(key) {
      checkKey(key);
      return (await plugin.get({ key })).value ?? null;
    },
    async set(key, value) {
      checkKey(key);
      await plugin.set({ key, value });
    },
    async delete(key) {
      checkKey(key);
      await plugin.delete({ key });
    },
  };
}
