import type { Platform } from '@ostrel/ui';
import { createFileUrl } from './adapters/files';
import { createInstallStatus } from './adapters/signing';

declare const __APP_VERSION__: string;

/** The browser's own connectivity signal; swapped for @capacitor/network when that plugin lands (T2.12). */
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
 * What the screens need from the phone beyond Core. Members that need a native plugin that does not exist yet
 * (share sheet, file picker, install status, keep-awake, system browser) are honest placeholders: they say so
 * instead of pretending. They are filled in by T2.10 (signing) and T2.12 (backup, share, picker).
 */
export function createIosPlatform(opts: { rootUri: string; convert?: (uri: string) => string }): Platform {
  const toUrl = createFileUrl(opts.rootUri, opts.convert);
  return {
    appVersion: __APP_VERSION__,
    projectContact: null,
    installStatus: createInstallStatus(),
    shareFile: async () => {
      throw new Error('sharing is not available in this build yet');
    },
    pickFile: async () => null,
    // A path from the image service is relative to the storage root; the web view needs the full file address.
    fileUrl: (path) => toUrl(path).url,
    releaseFileUrl: () => undefined,
    keepAwake: async () => undefined,
    connectivity: browserConnectivity(),
    openUrl: async (url) => {
      if (!/^https:\/\//i.test(url)) throw new Error('only https addresses can be opened');
      window.open(url, '_blank', 'noopener,noreferrer');
    },
  };
}
