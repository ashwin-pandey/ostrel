import '@ostrel/ui/theme.css';
import { createRoot } from 'react-dom/client';
import { App, createShellCore } from './app';

const root = document.getElementById('root');
if (!root) throw new Error('missing #root element');
createRoot(root).render(<App core={createShellCore()} />);
