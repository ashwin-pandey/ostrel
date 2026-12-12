import { describe, expect, it } from 'vitest';
import { createFakePorts } from '@ostrel/core/testing';
import type { Runner } from '@ostrel/source-runtime';
import { buildDiagnostics, createBootstrap } from './bootstrap';

const runner = (): Runner => ({ call: async () => undefined, dispose: () => undefined });

describe('bootstrap', () => {
  it('called twice returns the same Core (one Core per page load)', async () => {
    let opened = 0;
    const b = createBootstrap({
      openPorts: async () => {
        opened++;
        return createFakePorts();
      },
      createRunner: runner,
    });
    const [a, c] = await Promise.all([b.bootstrap(), b.bootstrap()]);
    expect(a).toBe(c);
    expect(await b.bootstrap()).toBe(a);
    expect(opened).toBe(1);
  });

  it('a failed start rejects, is not remembered, and a retry can succeed', async () => {
    let attempt = 0;
    const b = createBootstrap({
      openPorts: async () => {
        if (++attempt === 1) throw new Error('database is locked');
        return createFakePorts();
      },
      createRunner: runner,
    });
    await expect(b.bootstrap()).rejects.toThrow('database is locked');
    await expect(b.bootstrap()).resolves.toBeDefined();
    expect(attempt).toBe(2);
  });

  it('passes the Android limits (4 workers, 4 concurrent calls) when it builds the runner', async () => {
    let seen: { maxWorkers?: number } | undefined;
    const b = createBootstrap({
      openPorts: async () => createFakePorts(),
      createRunner: (o) => {
        seen = o;
        return runner();
      },
    });
    await b.bootstrap();
    expect(seen?.maxWorkers).toBe(4);
  });

  it('an install interrupted by backgrounding leaves no half-installed package after relaunch', async () => {
    const ports = createFakePorts();
    // what a killed install leaves behind: a staging folder and a version folder with no source_pkg row
    await ports.files.mkdir('staging/p');
    await ports.files.write('staging/p/index.js', new Uint8Array([1]));
    await ports.files.mkdir('sources/key/pkg/3');
    await ports.files.write('sources/key/pkg/3/index.js', new Uint8Array([1]));
    const b = createBootstrap({ openPorts: async () => ports, createRunner: runner });
    const core = await b.bootstrap();
    expect(await ports.files.stat('sources/key/pkg/3')).toBeNull();
    expect(await ports.files.stat('staging/p')).toBeNull();
    expect(await core.sources.list()).toEqual([]);
  });
});

describe('backup policy', () => {
  it('excludes the downloads root and the image cache from backup, not the database', async () => {
    const excluded: string[] = [];
    const b = createBootstrap({ openPorts: async () => createFakePorts(), createRunner: runner, excludeFromBackup: async (p) => void excluded.push(p) });
    await b.bootstrap();
    expect(excluded.sort()).toEqual(['cache/images', 'downloads']);
  });

  it('creates the folders first, so they exist to be excluded', async () => {
    const ports = createFakePorts();
    const b = createBootstrap({ openPorts: async () => ports, createRunner: runner, excludeFromBackup: async () => undefined });
    await b.bootstrap();
    expect((await ports.files.stat('downloads'))?.isDir).toBe(true);
    expect((await ports.files.stat('cache/images'))?.isDir).toBe(true);
  });

  it('a failing exclusion never stops the app from starting', async () => {
    const b = createBootstrap({
      openPorts: async () => createFakePorts(),
      createRunner: runner,
      excludeFromBackup: async () => {
        throw new Error('not supported');
      },
    });
    await expect(b.bootstrap()).resolves.toBeDefined();
  });
});

describe('buildDiagnostics', () => {
  it('lists the app version, iOS version, error name and message', () => {
    const text = buildDiagnostics({ appVersion: '0.1.0', osVersion: 'iOS 26.5', error: new TypeError('no such table') });
    expect(text).toContain('Ostrel 0.1.0');
    expect(text).toContain('iOS 26.5');
    expect(text).toContain('TypeError');
    expect(text).toContain('no such table');
  });

  it('never contains a web address, even when the error message holds one', () => {
    const text = buildDiagnostics({ appVersion: '0.1.0', osVersion: 'iOS 26.5', error: new Error('fetch https://example.invalid/x failed, see http://host/x') });
    expect(text).not.toMatch(/https?:\/\//);
    expect(text).toContain('[address removed]');
  });

  it('copes with a thrown value that is not an Error', () => {
    expect(buildDiagnostics({ appVersion: '0.1.0', osVersion: 'iOS', error: 'plain string' })).toContain('plain string');
  });
});

describe('buildDiagnostics with the build information', () => {
  const buildInfo = { version: '0.4.1', build: '337', commit: 'abcdef0123456789', dirty: false, builtAt: '2026-11-29T21:34:56.000Z', buildType: 'debug' as const };
  it('starts with the same block About copies, then the error', () => {
    const text = buildDiagnostics({ appVersion: '0.4.1', osVersion: 'iOS 26.5', buildInfo, error: new TypeError('no such table') });
    expect(text.split('\n').slice(0, 4)).toEqual(['Ostrel 0.4.1 (337)', 'Commit abcdef0', 'Built 2026-11-29 21:34 UTC', 'Build type: debug']);
    expect(text).toContain('Device: iOS 26.5');
    expect(text).toContain('TypeError: no such table');
  });
  it('has no address or path', () => {
    const text = buildDiagnostics({ appVersion: '0.4.1', osVersion: 'iOS 26.5', buildInfo, error: new Error('open /private/var/mobile/x failed at https://h.example.invalid/y') });
    expect(text).not.toMatch(/https?:\/\/|\/private\//);
  });
});
