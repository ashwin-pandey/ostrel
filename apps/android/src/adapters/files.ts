import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { FileNotFoundError, PathEscapeError, BodyTooLargeError, StorageFullError, type FilePort } from '@ostrel/core';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';
import { Device, type DevicePlugin } from './device';
import { isStorageFull } from './storage-error';

/** Where the app keeps everything, relative to `Directory.Library`. The image cache and downloads live below it. */
export const STORAGE_ROOT = 'Application Support/ostrel';

/** `read` goes through the bridge as base64; bodies above this are refused (docs/SPIKE_RESULTS.md, K2). */
export const MAX_READ_BYTES = 10 * 1024 * 1024;

type FileInfo = { name: string; type: 'file' | 'directory'; size: number; mtime?: number };

/** The part of `@capacitor/filesystem` this adapter uses. Tests pass an in-memory stand-in. */
export interface FsLike {
  readFile(o: { path: string; directory: Directory }): Promise<{ data: string | Blob }>;
  writeFile(o: { path: string; directory: Directory; data: string; recursive: boolean }): Promise<unknown>;
  deleteFile(o: { path: string; directory: Directory }): Promise<void>;
  rmdir(o: { path: string; directory: Directory; recursive: boolean }): Promise<void>;
  mkdir(o: { path: string; directory: Directory; recursive: boolean }): Promise<void>;
  stat(o: { path: string; directory: Directory }): Promise<FileInfo>;
  readdir(o: { path: string; directory: Directory }): Promise<{ files: (FileInfo | string)[] }>;
  getUri(o: { path: string; directory: Directory }): Promise<{ uri: string }>;
}

/**
 * Turns an app-relative path into its clean form: no empty or `.` segments, `..` resolved. A path that is absolute,
 * contains a backslash or a NUL, or climbs above the root throws PathEscapeError. The root itself is `''`.
 */
export function normalizePath(path: string): string {
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) throw new PathEscapeError(path);
  const out: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) throw new PathEscapeError(path);
      out.pop();
    } else {
      out.push(part);
    }
  }
  return out.join('/');
}

function isMissing(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown } | null;
  if (err?.code === 'NOT_FOUND' || err?.code === 'ENOENT') return true;
  return typeof err?.message === 'string' && /does not exist|doesn.t exist|no such file|not found/i.test(err.message);
}

function isEscape(e: unknown): boolean {
  return (e as { code?: unknown } | null)?.code === 'PATH_ESCAPE';
}

export type IosFilesOptions = {
  fs?: FsLike;
  device?: DevicePlugin;
  /** Confines the port to a folder below the storage root (the self-test gives each test its own). Escapes are still checked against this folder. */
  subdir?: string;
};

/**
 * FilePort over `@capacitor/filesystem` rooted at `Library/Application Support/ostrel/`. Paths are normalized here
 * and again by the native plugin. `replace` is the native `replaceItemAt` (the JS rename is never used, spike
 * decision 3) and `readHead` is native so a page's type can be checked without bringing the file into JS.
 */
export function createIosFiles(opts: IosFilesOptions = {}): FilePort {
  const fs = opts.fs ?? (Filesystem as unknown as FsLike);
  const device = opts.device ?? Device;
  const directory = Directory.Library;
  const sub = opts.subdir === undefined ? '' : normalizePath(opts.subdir);
  /** Root-relative path as the native plugin takes it. */
  const rel = (clean: string) => (sub === '' ? clean : clean === '' ? sub : `${sub}/${clean}`);
  const at = (clean: string) => (rel(clean) === '' ? STORAGE_ROOT : `${STORAGE_ROOT}/${rel(clean)}`);

  /** Runs a native call, turning "not found" into FileNotFoundError and a native path rejection into PathEscapeError. */
  async function native<T>(path: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (e) {
      if (isMissing(e)) throw new FileNotFoundError(path);
      if (isEscape(e)) throw new PathEscapeError(path);
      if (isStorageFull(e)) throw new StorageFullError();
      throw e;
    }
  }

  const refuseRoot = (clean: string, original: string): void => {
    if (clean === '') throw new PathEscapeError(original);
  };

  /** Creates a folder and its parents. The plugin refuses a folder that already exists even with `recursive`, so that is not an error. */
  async function mkdirp(clean: string): Promise<void> {
    try {
      await fs.mkdir({ path: at(clean), directory, recursive: true });
    } catch (e) {
      if (!/already exists/i.test(String((e as { message?: unknown } | null)?.message ?? ''))) throw e;
    }
  }

  return {
    async read(path) {
      const clean = normalizePath(path);
      const info = await native(path, () => fs.stat({ path: at(clean), directory }));
      if (info.type === 'directory') throw new FileNotFoundError(path);
      if (info.size > MAX_READ_BYTES) throw new BodyTooLargeError(`${path} is larger than the ${MAX_READ_BYTES} byte read limit`);
      const res = await native(path, () => fs.readFile({ path: at(clean), directory }));
      if (typeof res.data !== 'string') return new Uint8Array(await res.data.arrayBuffer());
      return base64ToBytes(res.data);
    },

    async readHead(path, bytes) {
      const clean = normalizePath(path);
      if (!Number.isInteger(bytes) || bytes < 1) throw new RangeError('readHead needs a length of at least 1 byte');
      refuseRoot(clean, path);
      const res = await native(path, () => device.readHead({ path: rel(clean), bytes }));
      return base64ToBytes(res.dataBase64);
    },

    async write(path, data) {
      const clean = normalizePath(path);
      refuseRoot(clean, path);
      await native(path, () => fs.writeFile({ path: at(clean), directory, data: bytesToBase64(data), recursive: true }));
    },

    async remove(path) {
      const clean = normalizePath(path);
      refuseRoot(clean, path);
      try {
        await fs.deleteFile({ path: at(clean), directory });
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    },

    async removeRecursive(path) {
      const clean = normalizePath(path);
      refuseRoot(clean, path);
      try {
        const info = await fs.stat({ path: at(clean), directory });
        if (info.type === 'directory') await fs.rmdir({ path: at(clean), directory, recursive: true });
        else await fs.deleteFile({ path: at(clean), directory });
      } catch (e) {
        if (!isMissing(e)) throw e;
      }
    },

    async mkdir(path) {
      const clean = normalizePath(path);
      await mkdirp(clean);
    },

    async stat(path) {
      const clean = normalizePath(path);
      try {
        const info = await fs.stat({ path: at(clean), directory });
        return { size: info.size, mtimeMs: info.mtime ?? 0, isDir: info.type === 'directory' };
      } catch (e) {
        if (isMissing(e)) return null;
        throw e;
      }
    },

    async list(dir) {
      const clean = normalizePath(dir);
      try {
        const res = await fs.readdir({ path: at(clean), directory });
        return res.files.map((f) => (typeof f === 'string' ? f : f.name));
      } catch (e) {
        if (isMissing(e)) return [];
        throw e;
      }
    },

    async replace(from, to) {
      const a = normalizePath(from);
      const b = normalizePath(to);
      refuseRoot(a, from);
      refuseRoot(b, to);
      const parent = b.includes('/') ? b.slice(0, b.lastIndexOf('/')) : '';
      if (parent !== '') await mkdirp(parent);
      await native(from, () => device.replace({ from: rel(a), to: rel(b) }));
    },

    async freeBytes() {
      return (await device.freeBytes()).bytes;
    },
  };
}

/**
 * Builds the `fileUrl(path)` the reader needs (T3.9): a URL the web view can load straight from disk, so a page
 * is never turned into base64 or a blob (spike decision 2). `rootUri` comes from `resolveRootUri` once at start-up.
 */
export function createFileUrl(rootUri: string, convert: (uri: string) => string = (u) => Capacitor.convertFileSrc(u)) {
  const base = rootUri.endsWith('/') ? rootUri.slice(0, -1) : rootUri;
  return (path: string): { url: string; release: () => void } => {
    const clean = normalizePath(path);
    return { url: convert(clean === '' ? base : `${base}/${clean}`), release: () => undefined };
  };
}

/** The native file URI of the storage root, for `createFileUrl`. */
export async function resolveRootUri(fs: FsLike = Filesystem as unknown as FsLike): Promise<string> {
  return (await fs.getUri({ path: STORAGE_ROOT, directory: Directory.Library })).uri;
}
