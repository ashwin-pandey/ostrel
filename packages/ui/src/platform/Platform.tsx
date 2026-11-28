import { createContext, useContext, type ReactNode } from 'react';

/** What the app knows about how long this install will keep opening (computed natively, see the install-status task). */
export type InstallStatusInfo = {
  level: 'ok' | 'soon' | 'critical' | 'unknown';
  remainingMs: number | null;
  installedAt: number | null;
  expiresAt: number | null;
  /** Where the expiry came from: the install profile, an estimate from the stored install date, or nowhere. */
  method: 'profile' | 'stored' | 'unknown';
};

/** Whether the phone has a network connection (`@capacitor/network` on device). Core never needs it; only screens do. */
export type Connectivity = { online(): boolean; subscribe(fn: (online: boolean) => void): () => void };

export type PickedFile = { name: string; bytes: Uint8Array };

/**
 * The few things a screen needs from the phone that are not part of `Core`: the share sheet, a file picker,
 * the app's own version and the install expiry. The mobile app supplies the real one; tests pass fakes.
 * Install details deliberately carry no Apple Account, team id or bundle id.
 */
export interface Platform {
  appVersion: string;
  /** The project's contact and takedown address, when one is configured. */
  projectContact: string | null;
  /** `null` when this build has no install profile (not a sideloaded build): then there is nothing to show. */
  installStatus(): Promise<InstallStatusInfo | null>;
  shareFile(file: { name: string; mime: string; bytes: Uint8Array }): Promise<void>;
  /** `null` when the user cancels. */
  pickFile(): Promise<PickedFile | null>;
  /** Turns an app-relative file path (from the image service) into a URL an image can show: `Capacitor.convertFileSrc` on device. */
  fileUrl(path: string): string;
  /** Called when a URL from `fileUrl` is no longer shown. A no-op on device; the test rig revokes its blob URL here. */
  releaseFileUrl(url: string): void;
  /** Keeps the screen on while reading (a Capacitor plugin on device). Pass false to release. */
  keepAwake(on: boolean): Promise<void>;
  connectivity: Connectivity;
  /** Opens an https address in the system browser (never inside the app's own web view). */
  openUrl(url: string): Promise<void>;
}

/** A platform with nothing available: used when no provider is mounted. */
export const noPlatform: Platform = {
  appVersion: '0.0.0',
  projectContact: null,
  installStatus: async () => null,
  shareFile: async () => {
    throw new Error('sharing is not available here');
  },
  pickFile: async () => null,
  fileUrl: (path) => path,
  releaseFileUrl: () => undefined,
  keepAwake: async () => undefined,
  connectivity: { online: () => true, subscribe: () => () => undefined },
  openUrl: async (url) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
};

const PlatformContext = createContext<Platform>(noPlatform);

export function PlatformProvider({ platform, children }: { platform: Platform; children: ReactNode }) {
  return <PlatformContext.Provider value={platform}>{children}</PlatformContext.Provider>;
}

export const usePlatform = (): Platform => useContext(PlatformContext);
