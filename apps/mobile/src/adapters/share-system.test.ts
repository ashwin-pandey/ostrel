import { bytesToBase64 } from '@ostrel/shared';
import { describe, expect, it, vi } from 'vitest';
import { createShare, MAX_FILE_BYTES, type BackupNativePlugin } from './share';
import { assertOpenable, createSystem, type SystemNativePlugin } from './system';

const sharePlugin = (over: Partial<BackupNativePlugin> = {}): BackupNativePlugin & { shareFile: ReturnType<typeof vi.fn> } =>
  ({ shareFile: vi.fn(async () => undefined), pickFile: vi.fn(async () => ({ cancelled: true })), ...over }) as never;

describe('createShare', () => {
  it('shareFile sends the file as base64 with its name and type', async () => {
    const p = sharePlugin();
    await createShare({ plugin: p }).shareFile({ name: 'ostrel-backup.json', mime: 'application/json', bytes: Uint8Array.of(0, 1, 2, 255) });
    expect(p.shareFile).toHaveBeenCalledWith({ name: 'ostrel-backup.json', mime: 'application/json', dataBase64: bytesToBase64(Uint8Array.of(0, 1, 2, 255)) });
  });

  it('shareFile refuses a file over 20 MB without calling the plugin', async () => {
    const p = sharePlugin();
    await expect(createShare({ plugin: p }).shareFile({ name: 'x', mime: 'a/b', bytes: new Uint8Array(MAX_FILE_BYTES + 1) })).rejects.toThrow(/too large/);
    expect(p.shareFile).not.toHaveBeenCalled();
  });

  it('shareFile passes a plugin failure on', async () => {
    const p = sharePlugin({ shareFile: vi.fn(async () => Promise.reject(new Error('no presenter'))) });
    await expect(createShare({ plugin: p }).shareFile({ name: 'x', mime: 'a/b', bytes: new Uint8Array(1) })).rejects.toThrow('no presenter');
  });

  it('pickFile is null when the user cancels, and null when nothing came back', async () => {
    expect(await createShare({ plugin: sharePlugin() }).pickFile()).toBeNull();
    expect(await createShare({ plugin: sharePlugin({ pickFile: async () => ({}) }) }).pickFile()).toBeNull();
  });

  it('pickFile returns the name and the bytes, binary included', async () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const file = await createShare({ plugin: sharePlugin({ pickFile: async () => ({ name: 'b.json', dataBase64: bytesToBase64(all) }) }) }).pickFile();
    expect(file).toEqual({ name: 'b.json', bytes: all });
  });

  it('pickFile gives a missing name a default and refuses an oversize file', async () => {
    expect((await createShare({ plugin: sharePlugin({ pickFile: async () => ({ dataBase64: '' }) }) }).pickFile())?.name).toBe('backup');
    const big = Buffer.alloc(MAX_FILE_BYTES + 1).toString('base64');
    await expect(createShare({ plugin: sharePlugin({ pickFile: async () => ({ name: 'x', dataBase64: big }) }) }).pickFile()).rejects.toThrow(/too large/);
  });
});

describe('createSystem', () => {
  const plugin = (over: Partial<SystemNativePlugin> = {}) => ({ keepAwake: vi.fn(async () => undefined), openUrl: vi.fn(async () => undefined), ...over }) as SystemNativePlugin & { keepAwake: ReturnType<typeof vi.fn>; openUrl: ReturnType<typeof vi.fn> };

  it('keepAwake passes the flag through and never throws', async () => {
    const p = plugin();
    const sys = createSystem({ plugin: p });
    await sys.keepAwake(true);
    await sys.keepAwake(false);
    expect(p.keepAwake.mock.calls).toEqual([[{ on: true }], [{ on: false }]]);
    await expect(createSystem({ plugin: plugin({ keepAwake: async () => Promise.reject(new Error('x')) }) }).keepAwake(true)).resolves.toBeUndefined();
  });

  it('openUrl opens an https address through the plugin', async () => {
    const p = plugin();
    await createSystem({ plugin: p }).openUrl('https://example.invalid/page?x=1');
    expect(p.openUrl).toHaveBeenCalledWith({ url: 'https://example.invalid/page?x=1' });
  });

  it('openUrl refuses everything that is not a plain https address, before the plugin is called', async () => {
    const p = plugin();
    const sys = createSystem({ plugin: p });
    for (const bad of ['http://example.invalid/', 'javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ostrel://x', '//example.invalid', 'example.invalid', '', 'https://user:pw@example.invalid/', 'https://user@example.invalid/', 'https://example.invalid/a b', 'https://example.invalid/\n', 'https://example.invalid\\@evil.invalid/']) {
      await expect(sys.openUrl(bad), bad).rejects.toThrow('only https');
    }
    expect(p.openUrl).not.toHaveBeenCalled();
  });

  it('assertOpenable accepts an upper-case scheme', () => {
    expect(() => assertOpenable('HTTPS://Example.Invalid/')).not.toThrow();
  });
});
