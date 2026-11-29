import { FileNotFoundError, PathEscapeError, type FilePort } from '../../ports';
import type { TestApi } from './test-api';

/** Behaviour every FilePort must have. `make` returns a fresh, empty store. */
export function runFilePortContract(make: () => Promise<FilePort>, t: TestApi): void {
  const { describe, it, expect } = t;
  const bytes = (...n: number[]) => Uint8Array.from(n);
  const sorted = (a: string[]) => [...a].sort();

  describe('FilePort contract', () => {
    it('write then read returns identical bytes', async () => {
      const f = await make();
      const all = Uint8Array.from({ length: 256 }, (_, i) => i);
      await f.write('a.bin', all);
      expect(await f.read('a.bin')).toEqual(all);
    });

    it('write creates missing parent directories', async () => {
      const f = await make();
      await f.write('x/y/z.bin', bytes(1));
      expect(await f.read('x/y/z.bin')).toEqual(bytes(1));
      expect((await f.stat('x/y'))?.isDir).toBe(true);
    });

    it('stat reports size and kind, and is null for a missing path', async () => {
      const f = await make();
      await f.write('s.bin', bytes(1, 2, 3));
      const st = await f.stat('s.bin');
      expect(st?.size).toBe(3);
      expect(st?.isDir).toBe(false);
      expect(await f.stat('nope')).toBeNull();
    });

    it('replace over an existing target ends with the new content and no source', async () => {
      const f = await make();
      await f.write('from', bytes(9, 9));
      await f.write('to', bytes(1));
      await f.replace('from', 'to');
      expect(await f.read('to')).toEqual(bytes(9, 9));
      expect(await f.stat('from')).toBeNull();
    });

    it('replace of several files into one directory works, as an install does (the directory exists after the first)', async () => {
      const f = await make();
      for (const n of ['a', 'b', 'c']) await f.write(`staging/${n}`, bytes(n.charCodeAt(0)));
      for (const n of ['a', 'b', 'c']) await f.replace(`staging/${n}`, `sources/k/p/1/${n}`);
      expect(await f.read('sources/k/p/1/b')).toEqual(bytes('b'.charCodeAt(0)));
      expect((await f.list('sources/k/p/1')).sort()).toEqual(['a', 'b', 'c']);
    });

    it('replace of a missing source throws FileNotFoundError', async () => {
      const f = await make();
      await expect(f.replace('missing', 'to')).rejects.toThrow(FileNotFoundError);
    });

    it('mkdir is idempotent', async () => {
      const f = await make();
      await f.mkdir('a/b');
      await f.mkdir('a/b');
      expect((await f.stat('a/b'))?.isDir).toBe(true);
    });

    it('removeRecursive deletes a tree', async () => {
      const f = await make();
      await f.write('d/x', bytes(1));
      await f.write('d/e/y', bytes(2));
      await f.removeRecursive('d');
      expect(await f.stat('d')).toBeNull();
      expect(await f.stat('d/e/y')).toBeNull();
    });

    it('remove of a missing path is a no-op', async () => {
      const f = await make();
      await f.remove('never-existed');
      expect(await f.stat('never-existed')).toBeNull();
    });

    it('list returns names only, files and directories', async () => {
      const f = await make();
      await f.write('d/x', bytes(1));
      await f.write('d/y/z', bytes(2));
      expect(sorted(await f.list('d'))).toEqual(['x', 'y']);
    });

    it('read of a missing path throws FileNotFoundError', async () => {
      const f = await make();
      await expect(f.read('missing')).rejects.toThrow(FileNotFoundError);
    });

    it('paths that escape the root throw PathEscapeError', async () => {
      const f = await make();
      for (const bad of ['../x', 'a/../../x', '/etc/passwd']) {
        await expect(f.write(bad, bytes(1))).rejects.toThrow(PathEscapeError);
        await expect(f.read(bad)).rejects.toThrow(PathEscapeError);
      }
    });

    it('readHead returns the first bytes, or the whole file when it is shorter', async () => {
      const f = await make();
      await f.write('img', bytes(1, 2, 3, 4, 5, 6));
      expect(await f.readHead('img', 4)).toEqual(bytes(1, 2, 3, 4));
      expect(await f.readHead('img', 100)).toEqual(bytes(1, 2, 3, 4, 5, 6));
    });

    it('readHead throws FileNotFoundError for a missing file and rejects a non-positive length', async () => {
      const f = await make();
      await expect(f.readHead('missing', 4)).rejects.toThrow(FileNotFoundError);
      await f.write('x', bytes(1));
      await expect(f.readHead('x', 0)).rejects.toThrow();
    });

    it('freeBytes is a positive number', async () => {
      const f = await make();
      expect(await f.freeBytes()).toBeGreaterThan(0);
    });
  });
}
