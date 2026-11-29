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
