import { registerPlugin } from '@capacitor/core';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';
import type { PickedFile } from '@ostrel/ui';

/** Same limit as the native side and as core's backup reader: a backup is text, never content. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** The native `Backup` plugin (ios/App/App/BackupPlugin.swift): the share sheet and the document picker. */
export interface BackupNativePlugin {
  shareFile(options: { name: string; mime: string; dataBase64: string }): Promise<void>;
  pickFile(): Promise<{ cancelled?: boolean; name?: string; dataBase64?: string }>;
}

export const BackupNative = registerPlugin<BackupNativePlugin>('Backup');

export function createShare(opts: { plugin?: BackupNativePlugin } = {}) {
  const plugin = opts.plugin ?? BackupNative;
  return {
    /** Shows the share sheet; resolves when it closes. */
    async shareFile(file: { name: string; mime: string; bytes: Uint8Array }): Promise<void> {
      if (file.bytes.length > MAX_FILE_BYTES) throw new Error('the file is too large to share');
      await plugin.shareFile({ name: file.name, mime: file.mime, dataBase64: bytesToBase64(file.bytes) });
    },
    /** `null` when the user cancels. */
    async pickFile(): Promise<PickedFile | null> {
      const res = await plugin.pickFile();
      if (res.cancelled || typeof res.dataBase64 !== 'string') return null;
      // Decoded size is known from the text length, so an oversize file is refused before it is decoded.
      if (Math.floor((res.dataBase64.length * 3) / 4) > MAX_FILE_BYTES) throw new Error('the file is too large to be a backup');
      const bytes = base64ToBytes(res.dataBase64);
      return { name: typeof res.name === 'string' && res.name !== '' ? res.name : 'backup', bytes };
    },
  };
}
