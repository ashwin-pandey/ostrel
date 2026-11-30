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

/** How this build was made. Fixed at build time; the same build number is the native CURRENT_PROJECT_VERSION. */
export type BuildInfo = {
  version: string;
  /** The commit count at build time, as text. */
  build: string;
  /** The full commit hash, or `unknown` outside a git checkout. */
  commit: string;
  /** True when tracked files had uncommitted changes at build time. */
  dirty: boolean;
  /** When the web bundle was built, as an ISO 8601 time, or empty when unknown. */
  builtAt: string;
  buildType: 'debug' | 'release' | 'unknown';
};

export type DeviceInfo = { osVersion: string; model: string };

/** The Android extension runtime as the phone reports it. */
export type RuntimeInfo = { embedded: boolean; state: string; heapLimitMb?: number; serverVersion?: string; /** Memory the runtime's process holds now, and what the phone has free (MB), when the phone can say. */ footprintMb?: number; availableMb?: number; /** The plain reason when the state is an error. */ detail?: string };

export type PickedFile = { name: string; bytes: Uint8Array };

/**
 * The few things a screen needs from the phone that are not part of `Core`: the share sheet, a file picker,
 * the app's own version and the install expiry. The mobile app supplies the real one; tests pass fakes.
 * Install details deliberately carry no Apple Account, team id or bundle id.
 */
export interface Platform {
  appVersion: string;
  /** The phone's preferred languages, most preferred first (BCP 47 tags). Lists start from these. */
  preferredLanguages: string[];
  buildInfo: BuildInfo;
  /** `null` when the phone cannot say (the web, tests). */
  deviceInfo(): Promise<DeviceInfo | null>;
  /** `null` when this platform has no extension runtime to ask. */
  runtimeInfo(): Promise<RuntimeInfo | null>;
  /** The newest lines of the app's diagnostics log for a bug report, or null when it cannot be read. Absent where no log is kept. */
  diagnosticsLog?: () => Promise<string | null>;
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
  preferredLanguages: [],
  buildInfo: { version: '0.0.0', build: '0', commit: 'unknown', dirty: false, builtAt: '', buildType: 'unknown' },
  deviceInfo: async () => null,
  runtimeInfo: async () => null,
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

/** The commit as seven characters, with a marker when the tree had uncommitted changes. */
export function commitLabel(info: BuildInfo): string {
  const short = info.commit.slice(0, 7);
  return info.dirty ? `${short} (uncommitted changes)` : short;
}

/** The build time as date and minute in UTC, or `unknown`. */
export function buildTimeLabel(info: BuildInfo): string {
  const t = Date.parse(info.builtAt);
  if (Number.isNaN(t)) return 'unknown';
  return `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** Keeps what a person can paste into a report: addresses, file paths and long token-like runs are removed. */
function plain(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, '')
    .replace(/\/[^\s/]+(?:\/[^\s/]+)+/g, '')
    .replace(/[A-Za-z0-9+_=-]{32,}/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

/**
 * The short plain-text block for a bug report: version, build, commit, time, type, device and runtime state. No addresses,
 * names or paths, whatever the fields hold.
 */
export function formatBuildInfo(parts: { buildInfo: BuildInfo; device: DeviceInfo | null; runtime: RuntimeInfo | null }): string {
  const { buildInfo: b, device, runtime } = parts;
  const lines = [`Ostrel ${plain(b.version)} (${plain(b.build)})`, `Commit ${plain(commitLabel(b))}`, `Built ${buildTimeLabel(b)}`, `Build type: ${plain(b.buildType)}`];
  if (device) lines.push(`Device: ${[plain(device.model), plain(device.osVersion)].filter(Boolean).join(', ')}`);
  if (!runtime) lines.push('Android extension runtime: not checked');
  else if (!runtime.embedded) lines.push('Android extension runtime: not included');
  else {
    const bits = ['included', plain(runtime.state)];
    if (runtime.heapLimitMb !== undefined) bits.push(`heap limit ${Math.round(runtime.heapLimitMb)} MB`);
    if (runtime.serverVersion) bits.push(`server ${plain(runtime.serverVersion)}`);
    lines.push(`Android extension runtime: ${bits.filter(Boolean).join(', ')}`);
  }
  return lines.join('\n');
}
