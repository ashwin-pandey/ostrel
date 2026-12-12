import { registerPlugin } from '@capacitor/core';

/** The native `System` plugin (ios/App/App/SystemPlugin.swift). */
export interface SystemNativePlugin {
  keepAwake(options: { on: boolean }): Promise<void>;
  openUrl(options: { url: string }): Promise<void>;
  /** The hardware identifier, for example `iPhone16,1`. */
  deviceModel(): Promise<{ model: string }>;
  /** Sends the app to the home screen and ends it a moment later. */
  quit(): Promise<void>;
}

export const SystemNative = registerPlugin<SystemNativePlugin>('System');

/** An address the system browser may open. The native side checks again; this fails early with a clear message. */
export function assertOpenable(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('only https addresses can be opened');
  }
  // eslint-disable-next-line no-control-regex
  if (parsed.protocol !== 'https:' || parsed.username !== '' || parsed.password !== '' || /[\u0000- \u007f\\]/.test(url)) {
    throw new Error('only https addresses can be opened');
  }
}

export function createSystem(opts: { plugin?: SystemNativePlugin } = {}) {
  const plugin = opts.plugin ?? SystemNative;
  return {
    /** Never throws: failing to keep the screen on must not break reading. */
    async keepAwake(on: boolean): Promise<void> {
      try {
        await plugin.keepAwake({ on });
      } catch {
        // ignore
      }
    },
    /** The hardware identifier, or `unknown` when it cannot be read. */
    async deviceModel(): Promise<string> {
      try {
        const { model } = await plugin.deviceModel();
        return /^[A-Za-z0-9,._-]{1,40}$/.test(model) ? model : 'unknown';
      } catch {
        return 'unknown';
      }
    },
    /** Closes the app (the unreadable-library screen). Never throws. */
    async quit(): Promise<void> {
      try {
        await plugin.quit();
      } catch {
        // ignore
      }
    },
    async openUrl(url: string): Promise<void> {
      assertOpenable(url);
      await plugin.openUrl({ url });
    },
  };
}
