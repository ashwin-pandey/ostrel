import '@ostrel/ui/theme.css';
import { PlatformProvider } from '@ostrel/ui';
import { createRoot } from 'react-dom/client';
import { App } from './app';
import { BootstrapGate } from './BootstrapGate';
import { createBootstrap } from './bootstrap';
import { openIosPorts } from './ios-ports';
import { resolveRootUri } from './adapters/files';
import { createIosPlatform } from './platform';
import { createWorkerFactory } from './worker/worker-factory';
import { createRunner } from '@ostrel/source-runtime';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

/** "Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X)" -> "iOS 26.5". */
function osVersion(): string {
  const m = /OS (\d+)[_.](\d+)/.exec(navigator.userAgent);
  return m ? `iOS ${m[1]}.${m[2]}` : 'iOS (unknown version)';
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
  });
  // iOS can stop the sandbox workers while the app is in the background: check them when it comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void app.runner()?.resume();
  });
  createRoot(root).render(
    <PlatformProvider platform={platform}>
      <BootstrapGate start={app.bootstrap} appVersion={platform.appVersion} osVersion={osVersion()}>
        {(core) => <App core={core} />}
      </BootstrapGate>
    </PlatformProvider>,
  );
}
