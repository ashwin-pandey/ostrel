import type { BuildInfo, Platform } from '@ostrel/ui';
import { readJvmDiagnosticsLog, readJvmRuntimeInfo, type JvmPluginLike } from './adapters/jvm';
import { createFileUrl } from './adapters/files';
import { createStableConnectivity } from './connectivity';
import { createShare } from './adapters/share';
import { createInstallStatus } from './adapters/signing';
import { createSystem } from './adapters/system';

declare const __APP_VERSION__: string;
declare const __BUILD_INFO__: BuildInfo;

/** "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X)" -> "iOS 26.5"; "(Linux; Android 14; ...)" -> "Android 14". */
export function osVersionFromUserAgent(userAgent: string): string {
  const android = /Android (\d+(?:\.\d+)?)/.exec(userAgent);
  if (android) return `Android ${android[1]}`;
  const m = /OS (\d+)[_.](\d+)/.exec(userAgent);
  return m ? `iOS ${m[1]}.${m[2]}` : 'iOS (unknown version)';
}

/** The browser's own connectivity signal (raw: see createStableConnectivity). */
function browserConnectivity(): Platform['connectivity'] {
  return {
    online: () => navigator.onLine,
    subscribe(fn) {
      const on = () => fn(true);
      const off = () => fn(false);
      window.addEventListener('online', on);
      window.addEventListener('offline', off);
      return () => {
        window.removeEventListener('online', on);
        window.removeEventListener('offline', off);
      };
    },
  };
}

/**
 * What the screens need from the phone beyond Core: install status (SigningPlugin), the share sheet and file picker
 * (BackupPlugin), keep-awake and the system browser (SystemPlugin). `projectContact` stays null until the project
 * has a contact address to show.
 */
export function createIosPlatform(opts: {
  rootUri: string;
  convert?: (uri: string) => string;
  /** Tests pass stand-ins for the native parts. */
  system?: Pick<ReturnType<typeof createSystem>, 'deviceModel'>;
  userAgent?: string;
  jvmPlugin?: Pick<JvmPluginLike, 'status'>;
}): Platform {
  const toUrl = createFileUrl(opts.rootUri, opts.convert);
  const share = createShare();
  const system = createSystem();
  return {
    appVersion: __APP_VERSION__,
    preferredLanguages: [...(navigator.languages ?? [navigator.language])].filter(Boolean),
    buildInfo: __BUILD_INFO__,
    diagnosticsLog: () => readJvmDiagnosticsLog(opts.jvmPlugin as JvmPluginLike | undefined),
    async deviceInfo() {
      const model = await (opts.system ?? system).deviceModel().catch(() => 'unknown');
      return { osVersion: osVersionFromUserAgent(opts.userAgent ?? navigator.userAgent), model };
    },
    async runtimeInfo() {
      const info = await readJvmRuntimeInfo(opts.jvmPlugin as JvmPluginLike | undefined);
      if (!info.runtimeEmbedded) return { embedded: false, state: 'unavailable' };
      return {
        embedded: true,
        state: info.state ?? 'unknown',
        ...(info.heapSettingMb === undefined ? {} : { heapLimitMb: info.heapSettingMb }),
        ...(info.serverVersion === undefined ? {} : { serverVersion: info.serverVersion }),
        ...(info.footprintMb === undefined ? {} : { footprintMb: info.footprintMb }),
        ...(info.availableMb === undefined ? {} : { availableMb: info.availableMb }),
      };
    },
    projectContact: null,
    installStatus: createInstallStatus(),
    shareFile: share.shareFile,
    pickFile: share.pickFile,
    // A path from the image service is relative to the storage root; the web view needs the full file address.
    fileUrl: (path) => toUrl(path).url,
    releaseFileUrl: () => undefined,
    keepAwake: system.keepAwake,
    // Steadied: the web view fires online/offline in bursts on a device, and a screen retrying on each event loops.
    connectivity: createStableConnectivity(browserConnectivity()),
    openUrl: system.openUrl,
  };
}
