import { registerPlugin } from '@capacitor/core';

/**
 * The native `Device` plugin (ios/App/Plugins/DevicePlugin.swift). Every path is relative to the app's storage root
 * (`Library/Application Support/ostrel/`); the plugin resolves it itself and rejects anything that leaves the root
 * with the error code `PATH_ESCAPE`. A missing file rejects with the code `NOT_FOUND`.
 */
export interface DevicePlugin {
  /** `volumeAvailableCapacityForImportantUsage`. */
  freeBytes(): Promise<{ bytes: number }>;
  /** Atomic replace through `FileManager.replaceItemAt` (a plain move when `to` does not exist). */
  replace(options: { from: string; to: string }): Promise<void>;
  /** The first `bytes` bytes of a file, base64 (the whole file when it is shorter). */
  readHead(options: { path: string; bytes: number }): Promise<{ dataBase64: string }>;
  /** Marks a file or folder as excluded from iCloud and device backups. */
  excludeFromBackup(options: { path: string }): Promise<void>;
  /** Launch arguments (`-selftest <suite>`, DEBUG fixture override). Empty in Release builds. */
  launchArgs(): Promise<{ args: string[] }>;
}

export const Device = registerPlugin<DevicePlugin>('Device');
