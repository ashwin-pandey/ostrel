import '@ostrel/ui/theme.css';
import { PlatformProvider } from '@ostrel/ui';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { BootstrapGate } from './BootstrapGate';
import { Network } from '@capacitor/network';
import type { Core } from '@ostrel/core';
import { startNetworkSync } from './adapters/network';
import { createBootstrap } from './bootstrap';
import { createForegroundRefresh } from './lifecycle';
import { openIosPorts } from './ios-ports';
import { startFreshDatabase } from './start-fresh';
import { Device } from './adapters/device';
import { createSystem } from './adapters/system';
import { createExpiryReminder } from './adapters/reminder';
import { createIosFiles, resolveRootUri } from './adapters/files';
import { CONNECTIVITY_LOG_ARGUMENT, CONNECTIVITY_LOG_PATH, startConnectivityLog } from './devtools/connectivity-log';
import { createIosPlatform, osVersionFromUserAgent } from './platform';
import { createWorkerFactory } from './worker/worker-factory';
import { createRunner } from '@ostrel/source-runtime';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

function osVersion(): string {
  return osVersionFromUserAgent(navigator.userAgent);
}

if (import.meta.env.MODE === 'selftest') {
  // Self-test builds only (vite build --mode selftest). The import is dropped from every other build.
  void import('./devtools/mount-selftest').then((m) => m.mountSelfTest(root));
} else {
  void resolveRootUri().then(
    (rootUri) => start(root, createIosPlatform({ rootUri })),
    () => {
      root.textContent = 'Ostrel could not find its storage folder. Restart the app.';
    },
  );
}

function start(root: HTMLElement, platform: ReturnType<typeof createIosPlatform>): void {
  const app = createBootstrap({
    openPorts: () => openIosPorts(),
    createRunner: ({ maxWorkers }) => createRunner(createWorkerFactory(), { maxWorkers }),
    excludeFromBackup: (path) => Device.excludeFromBackup({ path }),
  });
  // Offline and updates (T4.8): once the core is up, tell it about the network and refresh the library when the app opens
  // or comes back to the front. Neither blocks the first screen.
  let wired: Promise<Core> | undefined;
  const startCore = (): Promise<Core> => {
    wired ??= app.bootstrap().then((core) => {
      void startNetworkSync(Network, (state) => core.downloads.setNetwork(state));
      const refresh = createForegroundRefresh({
        updatesRun: async () => core.updates.run({ trigger: 'open' }),
        checkUpdates: async () => core.sources.checkUpdates(),
      });
      refresh.onForeground();
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') refresh.onForeground();
      });
      return core;
    });
    wired.catch(() => {
      wired = undefined; // Retry starts the core again
    });
    return wired;
  };
  // iOS can stop the sandbox workers while the app is in the background: check them when it comes back.
  // The expiry reminder follows the install status: set at start-up and again each time the app is shown.
  const reminder = createExpiryReminder({ installStatus: platform.installStatus });
  void reminder.sync();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void app.runner()?.resume();
      void reminder.sync();
    }
  });
  // Debug builds launched with -ostrel-debug-connectivity record the web view's online/offline events to a file.
  void Device.launchArgs().then(({ args }) => {
    if (!args.includes(CONNECTIVITY_LOG_ARGUMENT)) return;
    const files = createIosFiles();
    startConnectivityLog({
      win: window,
      doc: document,
      onLine: () => navigator.onLine,
      write: async (text) => {
        await files.write(CONNECTIVITY_LOG_PATH, new TextEncoder().encode(text));
      },
    });
  }, () => undefined);
  createRoot(root).render(
    <PlatformProvider platform={platform}>
      <BootstrapGate start={startCore} startFresh={startFreshDatabase} quit={() => void createSystem().quit()} appVersion={platform.appVersion} osVersion={osVersion()} buildInfo={platform.buildInfo}>
        {(core) => <App core={core} />}
      </BootstrapGate>
    </PlatformProvider>,
  );
}
