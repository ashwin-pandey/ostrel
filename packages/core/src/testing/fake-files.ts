import { FileNotFoundError, PathEscapeError, type FilePort } from '../ports';

export type FakeFilesOptions = { freeBytes?: number; now?: () => number };

function normalise(path: string): string {
  if (path.startsWith('/') || path.includes('\\') || /(^|\/)\.\.(\/|$)/.test(path)) throw new PathEscapeError(path);
  return path.split('/').filter((p) => p !== '' && p !== '.').join('/');
}

const parentOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** In-memory FilePort with the same path rules as the real adapters (no escaping the root). */
export function createFakeFiles(options: FakeFilesOptions = {}): FilePort {
  const now = options.now ?? Date.now;
  const files = new Map<string, { data: Uint8Array; mtimeMs: number }>();
  const dirs = new Set<string>();

  const addDirs = (path: string) => {
    for (let p = path; p !== ''; p = parentOf(p)) dirs.add(p);
  };

  return {
    read: async (path) => {
      const entry = files.get(normalise(path));
      if (!entry) throw new FileNotFoundError(path);
      return entry.data.slice();
    },
    readHead: async (path, bytes) => {
      if (!(bytes > 0)) throw new RangeError('bytes must be positive');
      const entry = files.get(normalise(path));
      if (!entry) throw new FileNotFoundError(path);
      return entry.data.slice(0, bytes);
    },
    write: async (path, data) => {
      const p = normalise(path);
      addDirs(parentOf(p));
      files.set(p, { data: data.slice(), mtimeMs: now() });
    },
    remove: async (path) => {
      files.delete(normalise(path));
    },
    removeRecursive: async (path) => {
      const p = normalise(path);
      for (const key of [...files.keys()]) if (key === p || key.startsWith(`${p}/`)) files.delete(key);
      for (const key of [...dirs]) if (key === p || key.startsWith(`${p}/`)) dirs.delete(key);
    },
    mkdir: async (path) => {
      addDirs(normalise(path));
    },
    stat: async (path) => {
      const p = normalise(path);
      const file = files.get(p);
      if (file) return { size: file.data.length, mtimeMs: file.mtimeMs, isDir: false };
      if (dirs.has(p)) return { size: 0, mtimeMs: 0, isDir: true };
      return null;
    },
    list: async (dir) => {
      const d = normalise(dir);
      const names = new Set<string>();
      for (const key of [...files.keys(), ...dirs]) if (key !== d && parentOf(key) === d) names.add(key.slice(d === '' ? 0 : d.length + 1));
      return [...names].sort();
    },
    replace: async (from, to) => {
      const f = normalise(from);
      const t = normalise(to);
      const entry = files.get(f);
      if (!entry) throw new FileNotFoundError(from);
      addDirs(parentOf(t));
      files.set(t, { data: entry.data, mtimeMs: now() });
      if (f !== t) files.delete(f);
    },
    freeBytes: async () => options.freeBytes ?? 10 * 1024 ** 3,
  };
}
