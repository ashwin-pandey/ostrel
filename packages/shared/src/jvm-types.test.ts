import { describe, expect, it } from 'vitest';
import { ApkRepoEntrySchema, FilterDefSchema, HttpOrHttpsUrlSchema, SettingDefSchema, SOURCE_BACKENDS } from './index';

describe('J1.4 shared schema additions', () => {
  it('knows the two source backends', () => {
    expect([...SOURCE_BACKENDS]).toEqual(['js', 'jvm']);
  });

  it('SettingDef gains header, an optional summary, and secret text', () => {
    expect(SettingDefSchema.parse({ type: 'header', label: 'Images' }).type).toBe('header');
    expect(SettingDefSchema.parse({ type: 'toggle', key: 'k', label: 'L', summary: 'Why this exists' })).toMatchObject({ summary: 'Why this exists' });
    expect(SettingDefSchema.parse({ type: 'text', key: 'pw', label: 'Password', secret: true })).toMatchObject({ secret: true });
    expect(SettingDefSchema.safeParse({ type: 'toggle', key: 'k', label: 'L', summary: 'x'.repeat(501) }).success).toBe(false);
    expect(SettingDefSchema.parse({ type: 'toggle', key: 'k', label: 'L' })).toEqual({ type: 'toggle', key: 'k', label: 'L' }); // old shapes unchanged
  });

  it('FilterDef is unchanged: APK filter groups are flattened to header plus items by the JVM runner', () => {
    expect(FilterDefSchema.parse({ type: 'header', label: 'Genres' }).type).toBe('header');
    expect(FilterDefSchema.safeParse({ type: 'group', label: 'Genres', items: [] }).success).toBe(false);
  });

  it('HttpOrHttpsUrlSchema accepts http and https and nothing else', () => {
    expect(HttpOrHttpsUrlSchema.safeParse('http://a.example.invalid/x').success).toBe(true);
    expect(HttpOrHttpsUrlSchema.safeParse('https://a.example.invalid/x').success).toBe(true);
    expect(HttpOrHttpsUrlSchema.safeParse('ftp://a.example.invalid/x').success).toBe(false);
    expect(HttpOrHttpsUrlSchema.safeParse('javascript:alert(1)').success).toBe(false);
  });

  it('ApkRepoEntrySchema describes one APK row without domains or permissions', () => {
    const row = { pkg: 'com.example.ext', name: 'Example', versionCode: 12, libVersion: 15, signerSha256: 'a'.repeat(64), versionName: '1.5.12', apkUrl: 'https://r.example.invalid/apk/example-v1.5.12.apk', lang: 'en', contentWarning: 'mixed', sources: [{ key: '1', name: 'S', lang: 'en', homeUrl: 'http://s.example.invalid/' }] };
    expect(ApkRepoEntrySchema.parse(row)).toMatchObject({ pkg: 'com.example.ext', libVersion: 15 });
    expect(ApkRepoEntrySchema.safeParse({ ...row, signerSha256: 'short' }).success).toBe(false);
    expect(ApkRepoEntrySchema.safeParse({ ...row, apkUrl: 'http://r.example.invalid/a.apk' }).success).toBe(false);
    expect(ApkRepoEntrySchema.safeParse({ ...row, apkUrl: 'file:///a.apk' }).success).toBe(false);
    expect(ApkRepoEntrySchema.safeParse({ ...row, versionCode: 0 }).success).toBe(false);
    expect(ApkRepoEntrySchema.safeParse({ ...row, sources: [] }).success).toBe(false);
  });
});

describe('J4 relaxed output schemas for APK sources', () => {
  it('accept plain http addresses where the JS schemas require https', async () => {
    const { SMangaSchema, SMangaJvmSchema, PageSchema, PageJvmSchema, MangaPageJvmSchema } = await import('./index');
    const manga = { key: 'k', title: 't', coverUrl: 'http://img.example.invalid/c.jpg' };
    expect(SMangaSchema.safeParse(manga).success).toBe(false);
    expect(SMangaJvmSchema.safeParse(manga).success).toBe(true);
    expect(SMangaJvmSchema.safeParse({ ...manga, coverUrl: 'javascript:1' }).success).toBe(false);
    expect(PageSchema.safeParse({ url: 'http://i.example.invalid/1.jpg' }).success).toBe(false);
    expect(PageJvmSchema.safeParse({ url: 'http://i.example.invalid/1.jpg', imageUrl: 'http://i.example.invalid/2.jpg' }).success).toBe(true);
    expect(MangaPageJvmSchema.safeParse({ items: [manga], hasNext: false }).success).toBe(true);
  });
});
