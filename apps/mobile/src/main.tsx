import '@ostrel/ui/theme.css';
import { createRoot } from 'react-dom/client';
import { App, createShellCore } from './app';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');

if (import.meta.env.MODE === 'selftest') {
  // Self-test builds only (vite build --mode selftest). The import is dropped from every other build.
  void import('./devtools/mount-selftest').then((m) => m.mountSelfTest(root));
} else {
  createRoot(root).render(<App core={createShellCore()} />);
}
