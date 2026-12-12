import { describe, expect, it } from 'vitest';
import { createIosPlatform } from './platform';

describe('createIosPlatform', () => {
  const rootUri = 'file:///var/mobile/Containers/Data/Application/ABC/Library/Application%20Support/ostrel';
  const platform = createIosPlatform({ rootUri, convert: (u) => `capacitor://localhost/_capacitor_file_${u.slice('file://'.length)}` });

  it('fileUrl turns an app-relative path into a full address the web view can load, below the storage root', () => {
    expect(platform.fileUrl('images/ab/cd.png')).toBe(`capacitor://localhost/_capacitor_file_${rootUri.slice('file://'.length)}/images/ab/cd.png`);
  });

  it('fileUrl refuses a path that climbs out of the storage root', () => {
    expect(() => platform.fileUrl('../secret')).toThrow();
    expect(() => platform.fileUrl('/etc/passwd')).toThrow();
  });

  it('connectivity reads the browser online flag', () => {
    expect(typeof platform.connectivity.online()).toBe('boolean');
  });

  it('openUrl only opens https addresses', async () => {
    await expect(platform.openUrl('http://example.invalid/')).rejects.toThrow();
    await expect(platform.openUrl('javascript:alert(1)')).rejects.toThrow();
  });
});

describe('createIosPlatform build and device information', () => {
  it('carries the build information fixed at build time, with the project version', () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u });
    expect(p.buildInfo).toMatchObject({ version: '0.0.0-test', build: '0', commit: 'unknown', dirty: false });
    expect(p.appVersion).toBe(p.buildInfo.version);
  });
  it('reads the iOS version from the user agent and the model from the system plugin', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, system: { deviceModel: async () => 'iPhone16,1' }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_5 like Mac OS X)' });
    expect(await p.deviceInfo()).toEqual({ osVersion: 'iOS 26.5', model: 'iPhone16,1' });
  });
  it('reads the Android version from the user agent', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, system: { deviceModel: async () => 'M2010J19SI' }, userAgent: 'Mozilla/5.0 (Linux; Android 14; M2010J19SI) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' });
    expect(await p.deviceInfo()).toEqual({ osVersion: 'Android 14', model: 'M2010J19SI' });
  });
  it('still answers when the model cannot be read', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, system: { deviceModel: async () => { throw new Error('x'); } }, userAgent: 'nothing useful' });
    expect(await p.deviceInfo()).toEqual({ osVersion: 'iOS (unknown version)', model: 'unknown' });
  });
  it('reports the extension runtime from the plugin status', async () => {
    const plugin = { status: async () => ({ state: 'running', heapMB: 512, runtimeEmbedded: true, serverVersion: '1.2.3-abc' }) };
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, jvmPlugin: plugin as never });
    expect(await p.runtimeInfo()).toEqual({ embedded: true, state: 'running', heapLimitMb: 512, serverVersion: '1.2.3-abc' });
  });
  it('a missing plugin reads as not embedded', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, jvmPlugin: { status: async () => { throw new Error('no plugin'); } } as never });
    expect(await p.runtimeInfo()).toEqual({ embedded: false, state: 'unavailable' });
  });
});

describe('createIosPlatform preferred languages', () => {
  it('lists the web view languages, most preferred first, as plain tags', () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u });
    expect(Array.isArray(p.preferredLanguages)).toBe(true);
    expect(p.preferredLanguages.every((l) => typeof l === 'string' && l.length > 0)).toBe(true);
  });
});

describe('createIosPlatform diagnostics log', () => {
  it('reads the newest lines from the plugin, scrubbed', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, jvmPlugin: { readLog: async () => ({ text: 'a line\nat https://leak.example.invalid/x' }) } as never });
    const text = await p.diagnosticsLog!();
    expect(text).toContain('a line');
    expect(text).not.toMatch(/leak\.example|https?:/);
  });
  it('is null when the plugin cannot say', async () => {
    const p = createIosPlatform({ rootUri: 'file:///x/', convert: (u) => u, jvmPlugin: { readLog: async () => { throw new Error('x'); } } as never });
    expect(await p.diagnosticsLog!()).toBeNull();
  });
});
