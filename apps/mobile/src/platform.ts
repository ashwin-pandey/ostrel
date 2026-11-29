import type { Platform } from '@ostrel/ui';
import { createFileUrl } from './adapters/files';
import { createStableConnectivity } from './connectivity';
import { createShare } from './adapters/share';
import { createInstallStatus } from './adapters/signing';
import { createSystem } from './adapters/system';

declare const __APP_VERSION__: string;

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
export function createIosPlatform(opts: { rootUri: string; convert?: (uri: string) => string }): Platform {
  const toUrl = createFileUrl(opts.rootUri, opts.convert);
  const share = createShare();
  const system = createSystem();
  return {
    appVersion: __APP_VERSION__,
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
