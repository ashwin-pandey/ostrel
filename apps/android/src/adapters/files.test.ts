import { runFilePortContract } from '@ostrel/core/testing/contracts';
import { BodyTooLargeError, FileNotFoundError, PathEscapeError, StorageFullError } from '@ostrel/core';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';
import { describe, expect, it, vi } from 'vitest';
import type { DevicePlugin } from './device';
import { createFileUrl, createIosFiles, MAX_READ_BYTES, normalizePath, resolveRootUri, STORAGE_ROOT, type FsLike } from './files';

type Entry = { dir: true } | { dir: false; data: Uint8Array; mtime: number };

/** An in-memory stand-in for @capacitor/filesystem and the Device plugin, with the real plugins' error messages. */
function fakeNative() {
  const tree = new Map<string, Entry>([[STORAGE_ROOT, { dir: true }]]);
  const calls: string[] = [];
  const log = (name: string) => calls.push(name);
  const err = (message: string, code?: string) => Object.assign(new Error(message), code ? { code } : {});
  const parentOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
  const mkdirs = (p: string) => {
    for (let cur = p; cur.length >= STORAGE_ROOT.length; cur = parentOf(cur)) if (!tree.has(cur)) tree.set(cur, { dir: true });
  };
  const sizeOf = (e: Entry) => (e.dir ? 0 : e.data.length);

  const fs: FsLike = {
    async readFile({ path }) {
      log('readFile');
      const e = tree.get(path);
      if (!e || e.dir) throw err('File does not exist');
      return { data: bytesToBase64(e.data) };
    },
    async writeFile({ path, data, recursive }) {
      log('writeFile');
      if (!tree.has(parentOf(path)) && !recursive) throw err('Parent directory does not exist');
      mkdirs(parentOf(path));
      tree.set(path, { dir: false, data: base64ToBytes(data), mtime: 1_700_000_000_000 });
    },
    async deleteFile({ path }) {
      log('deleteFile');
      const e = tree.get(path);
      if (!e || e.dir) throw err('File does not exist');
      tree.delete(path);
    },
    async rmdir({ path, recursive }) {
      log('rmdir');
      const e = tree.get(path);
      if (!e?.dir) throw err('Directory does not exist');
      const kids = [...tree.keys()].filter((k) => k.startsWith(`${path}/`));
      if (kids.length > 0 && !recursive) throw err('Folder is not empty');
      for (const k of kids) tree.delete(k);
      tree.delete(path);
    },
    async mkdir({ path, recursive }) {
      log('mkdir');
      if (tree.has(path)) {
        if (recursive) return;
        throw err('Directory already exists');
      }
      mkdirs(path);
    },
    async stat({ path }) {
      log('stat');
      const e = tree.get(path);
      if (!e) throw err('File does not exist');
      return { name: path.slice(path.lastIndexOf('/') + 1), type: e.dir ? 'directory' : 'file', size: sizeOf(e), mtime: e.dir ? 0 : e.mtime };
    },
    async readdir({ path }) {
      log('readdir');
      const e = tree.get(path);
      if (!e?.dir) throw err('Directory does not exist');
      const names = new Set<string>();
      for (const k of tree.keys()) if (k.startsWith(`${path}/`)) names.add(k.slice(path.length + 1).split('/')[0] as string);
      return { files: [...names].map((name) => ({ name, type: tree.get(`${path}/${name}`)?.dir ? ('directory' as const) : ('file' as const), size: 0 })) };
    },
    async getUri({ path }) {
      return { uri: `file:///var/mobile/Containers/Data/Application/ID/Library/${path}` };
    },
  };

  const abs = (p: string) => `${STORAGE_ROOT}/${p}`;
  const device: DevicePlugin = {
    async freeBytes() {
      log('device.freeBytes');
      return { bytes: 5_000_000_000 };
    },
    async replace({ from, to }) {
      log('device.replace');
      const src = tree.get(abs(from));
      if (!src || src.dir) throw err('source does not exist', 'NOT_FOUND');
      tree.set(abs(to), src);
      tree.delete(abs(from));
    },
    async readHead({ path, bytes }) {
      log('device.readHead');
      const e = tree.get(abs(path));
      if (!e || e.dir) throw err('file does not exist', 'NOT_FOUND');
      return { dataBase64: bytesToBase64(e.data.slice(0, bytes)) };
    },
    async excludeFromBackup() {
      log('device.excludeFromBackup');
    },
    async launchArgs() {
      return { args: [] };
    },
  };
  return { fs, device, tree, calls };
}

const make = () => {
  const n = fakeNative();
  return { files: createIosFiles({ fs: n.fs, device: n.device }), ...n };
};

describe('normalizePath', () => {
  it('normalizes a/./b//c to a/b/c', () => {
    expect(normalizePath('a/./b//c')).toBe('a/b/c');
    expect(normalizePath('a/b/')).toBe('a/b');
    expect(normalizePath('a/../b')).toBe('b');
    expect(normalizePath('')).toBe('');
    expect(normalizePath('.')).toBe('');
  });

  it('rejects ../x and absolute paths', () => {
    expect(() => normalizePath('../x')).toThrow(PathEscapeError);
    expect(() => normalizePath('/etc/passwd')).toThrow(PathEscapeError);
  });

  it('rejects a path whose normalized form escapes the root', () => {
    expect(() => normalizePath('a/../../x')).toThrow(PathEscapeError);
    expect(() => normalizePath('a/b/../../..')).toThrow(PathEscapeError);
  });

  it('rejects backslashes and NUL bytes', () => {
    expect(() => normalizePath('a\\b')).toThrow(PathEscapeError);
    expect(() => normalizePath('a\0b')).toThrow(PathEscapeError);
  });
});

describe('createIosFiles', () => {
  it('passes the storage root and Directory.Library to the plugin and never an escaping path', async () => {
    const { files, fs } = make();
    const spy = vi.spyOn(fs, 'writeFile');
    await files.write('a/./b//c.bin', Uint8Array.of(1));
    expect(spy).toHaveBeenCalledWith({ path: `${STORAGE_ROOT}/a/b/c.bin`, directory: 'LIBRARY', data: bytesToBase64(Uint8Array.of(1)), recursive: true });
    await expect(files.write('../x', Uint8Array.of(1))).rejects.toThrow(PathEscapeError);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('maps a write that ran out of space to StorageFullError, for write and replace, by code or by message', async () => {
    const { files, fs, device } = make();
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(Object.assign(new Error('The file could not be saved because there is not enough space.'), {}));
    await expect(files.write('a', Uint8Array.of(1))).rejects.toThrow(StorageFullError);
    vi.spyOn(fs, 'writeFile').mockRejectedValueOnce(new Error('No space left on device'));
    await expect(files.write('a', Uint8Array.of(1))).rejects.toThrow(StorageFullError);
    await files.write('from', Uint8Array.of(1));
    vi.spyOn(device, 'replace').mockRejectedValueOnce(Object.assign(new Error('replace failed'), { code: 'STORAGE_FULL' }));
    await expect(files.replace('from', 'to')).rejects.toThrow(StorageFullError);
  });

  it('maps plugin "file does not exist" to FileNotFoundError', async () => {
    const { files } = make();
    await expect(files.read('nope')).rejects.toThrow(FileNotFoundError);
    await expect(files.readHead('nope', 4)).rejects.toThrow(FileNotFoundError);
    await expect(files.replace('nope', 'to')).rejects.toThrow(FileNotFoundError);
  });

  it('maps a native PATH_ESCAPE rejection to PathEscapeError', async () => {
    const n = fakeNative();
    n.device.readHead = async () => {
      throw Object.assign(new Error('escapes'), { code: 'PATH_ESCAPE' });
    };
    await expect(createIosFiles({ fs: n.fs, device: n.device }).readHead('a', 4)).rejects.toThrow(PathEscapeError);
  });

  it('replace calls the native replace, never Filesystem.rename', async () => {
    const n = fakeNative();
    const guarded = new Proxy(n.fs, {
      get(target, prop, receiver) {
        if (prop === 'rename' || prop === 'copy') throw new Error(`Filesystem.${String(prop)} must not be used`);
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const files = createIosFiles({ fs: guarded, device: n.device });
    await files.write('from', Uint8Array.of(1));
    await files.write('to', Uint8Array.of(2));
    await files.replace('from', 'to');
    expect(n.calls).toContain('device.replace');
    expect(await files.read('to')).toEqual(Uint8Array.of(1));
  });

  it('replace creates the target folder first', async () => {
    const { files } = make();
    await files.write('tmp/x', Uint8Array.of(7));
    await files.replace('tmp/x', 'deep/er/x');
    expect(await files.read('deep/er/x')).toEqual(Uint8Array.of(7));
  });

  it('replace into a directory that already exists works when the plugin refuses to mkdir an existing one', async () => {
    const n = fakeNative();
    const files = createIosFiles({
      fs: {
        ...n.fs,
        mkdir: async (o) => {
          if (n.tree.has(o.path)) throw new Error("Directory at '/x' already exists, cannot be overwritten.");
          await n.fs.mkdir(o);
        },
      },
      device: n.device,
    });
    await files.write('tmp/a', Uint8Array.of(1));
    await files.write('tmp/b', Uint8Array.of(2));
    await files.replace('tmp/a', 'sources/k/p/1/a');
    await files.replace('tmp/b', 'sources/k/p/1/b');
    expect(await files.read('sources/k/p/1/b')).toEqual(Uint8Array.of(2));
  });

  it('mkdir twice does not throw, even when the plugin reports "already exists"', async () => {
    const n = fakeNative();
    const files = createIosFiles({
      fs: {
        ...n.fs,
        mkdir: async (o) => {
          if (n.tree.has(o.path)) throw new Error('Directory already exists');
          await n.fs.mkdir(o);
        },
      },
      device: n.device,
    });
    await files.mkdir('a/b');
    await files.mkdir('a/b');
    expect((await files.stat('a/b'))?.isDir).toBe(true);
  });

  it('the storage root itself can be listed, created and statted but never deleted, replaced or overwritten', async () => {
    const { files } = make();
    await files.mkdir('');
    expect((await files.stat(''))?.isDir).toBe(true);
    expect(await files.list('')).toEqual([]);
    for (const op of [() => files.remove(''), () => files.removeRecursive('.'), () => files.write('', Uint8Array.of(1)), () => files.replace('', 'x'), () => files.replace('x', '')]) {
      await expect(op()).rejects.toThrow(PathEscapeError);
    }
  });

  it('removeRecursive also removes a plain file, and a missing path is not an error', async () => {
    const { files } = make();
    await files.write('f', Uint8Array.of(1));
    await files.removeRecursive('f');
    await files.removeRecursive('never');
    expect(await files.stat('f')).toBeNull();
  });

  it('list of a missing directory is empty', async () => {
    expect(await make().files.list('missing')).toEqual([]);
  });

  it('read refuses a file above the bridge limit without reading it', async () => {
    const { files, fs, tree } = make();
    tree.set(`${STORAGE_ROOT}/big`, { dir: false, data: new Uint8Array(MAX_READ_BYTES + 1), mtime: 0 });
    const readFile = vi.spyOn(fs, 'readFile');
    await expect(files.read('big')).rejects.toThrow(BodyTooLargeError);
    expect(readFile).not.toHaveBeenCalled();
  });

  it('read of a directory is FileNotFoundError', async () => {
    const { files } = make();
    await files.mkdir('d');
    await expect(files.read('d')).rejects.toThrow(FileNotFoundError);
  });

  it('readHead goes through the native plugin and never reads the whole file into JS', async () => {
    const { files, calls } = make();
    await files.write('img', Uint8Array.of(1, 2, 3, 4, 5));
    calls.length = 0;
    expect(await files.readHead('img', 3)).toEqual(Uint8Array.of(1, 2, 3));
    expect(calls).toEqual(['device.readHead']);
  });

  it('stat reports size, kind and modification time', async () => {
    const { files } = make();
    await files.write('s', Uint8Array.of(1, 2));
    expect(await files.stat('s')).toEqual({ size: 2, mtimeMs: 1_700_000_000_000, isDir: false });
  });

  it('freeBytes comes from the native plugin', async () => {
    expect(await make().files.freeBytes()).toBe(5_000_000_000);
  });
});

describe('createIosFiles with a subdir', () => {
  it('confines every path to the subfolder, including native replace and readHead, and still rejects escapes', async () => {
    const n = fakeNative();
    const files = createIosFiles({ fs: n.fs, device: n.device, subdir: 'selftest/run1' });
    await files.write('a/x', Uint8Array.of(1, 2, 3));
    expect(n.tree.has(`${STORAGE_ROOT}/selftest/run1/a/x`)).toBe(true);
    await files.replace('a/x', 'b/y');
    expect(n.tree.has(`${STORAGE_ROOT}/selftest/run1/b/y`)).toBe(true);
    expect(await files.readHead('b/y', 2)).toEqual(Uint8Array.of(1, 2));
    expect((await files.list('')).sort()).toEqual(['a', 'b']); // the emptied source folder stays
    await expect(files.read('../other')).rejects.toThrow(PathEscapeError);
    await expect(files.read('/etc/passwd')).rejects.toThrow(PathEscapeError);
  });
});

describe('FilePort contract on the iOS adapter (in-memory plugins)', () => {
  runFilePortContract(async () => make().files, { describe, it, expect });
});

describe('FilePort contract on the iOS adapter with a subdir', () => {
  runFilePortContract(
    async () => {
      const n = fakeNative();
      return createIosFiles({ fs: n.fs, device: n.device, subdir: 'selftest/t1' });
    },
    { describe, it, expect },
  );
});

describe('createFileUrl', () => {
  it('turns an app path into a convertFileSrc URL of the storage root, without base64 or blobs', () => {
    const fileUrl = createFileUrl('file:///data/Library/Application Support/ostrel/', (u) => `capacitor://localhost/_capacitor_file_${u.slice('file://'.length)}`);
    const { url, release } = fileUrl('cache/images/ab12');
    expect(url).toBe('capacitor://localhost/_capacitor_file_/data/Library/Application Support/ostrel/cache/images/ab12');
    expect(() => release()).not.toThrow();
    expect(() => fileUrl('../x')).toThrow(PathEscapeError);
  });

  it('resolveRootUri asks the plugin for the storage root', async () => {
    const { fs } = make();
    expect(await resolveRootUri(fs)).toMatch(/Library\/Application Support\/ostrel$/);
  });
});
