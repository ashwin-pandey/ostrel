import { render, type RenderResult } from '@testing-library/react';
import { createStubCore, type AvailablePackage, type Category, type Chapter, type Core, type HistoryItem, type Manga, type LibraryItem, type CoreOverrides, type InstallPlan, type Repo, type RepoPreview, type SourceInfo, type SourcePkg, type UpdatePlan } from '@ostrel/core';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { noPlatform, PlatformProvider, type InstallStatusInfo, type Platform } from '../platform/Platform';
import { CoreProvider } from '../shell/CoreProvider';

/** Renders a screen with a stub Core (only the methods given in `overrides` work) inside a memory router. */
export function renderWithCore(ui: ReactElement, opts: { core?: Core; overrides?: CoreOverrides; /** One start address, or a whole history stack (then `index` is the entry shown first; default the last). */ path?: string | string[]; index?: number; platform?: Partial<Platform> } = {}): RenderResult & { core: Core } {
  const core = opts.core ?? createStubCore(opts.overrides);
  const result = render(
    <MemoryRouter initialEntries={Array.isArray(opts.path) ? opts.path : [opts.path ?? '/']} {...(opts.index !== undefined ? { initialIndex: opts.index } : {})}>
      <CoreProvider core={core}>
        <PlatformProvider platform={{ ...noPlatform, ...opts.platform }}>{ui}</PlatformProvider>
      </CoreProvider>
    </MemoryRouter>,
  );
  return { core, ...result };
}

export const NOTICE =
  'You are adding a third-party source repository. This app does not provide, review, host, or endorse any source and has no affiliation with any content provider. Sources you add fetch content from third-party sites on your behalf. You are responsible for making sure your use of any source complies with the law and the terms of the sites involved. Sources can be written by anyone and run code on your device inside a sandbox.';

export const FINGERPRINT = '9a3fc21e77b04d58e1a602cb83f45d19aabbccddeeff00112233445566778899';

export const repo = (o: Partial<Repo> = {}): Repo => ({
  id: 1,
  url: 'https://repo.example.invalid/catalog',
  name: 'My Repo',
  badgeLabel: null,
  signingKey: FINGERPRINT,
  addedAt: Date.UTC(2026, 10, 14),
  consentedAt: Date.UTC(2026, 10, 14),
  enabled: true,
  lastRefreshedAt: Date.UTC(2026, 10, 29, 10, 0),
  keyChanged: false,
  servedSigningKey: null,
  ...o,
});

export const preview = (o: Partial<RepoPreview> = {}): RepoPreview => ({
  name: 'My Repo',
  badgeLabel: null,
  host: 'repo.example.invalid',
  requestedHost: 'repo.example.invalid',
  redirected: false,
  sourceCount: 12,
  warningCounts: { safe: 9, mixed: 2, nsfw: 1 },
  signingKey: FINGERPRINT,
  noticeText: NOTICE,
  ...o,
});

export const available = (o: Partial<AvailablePackage> = {}): AvailablePackage => ({
  pkgId: 'com.example.one',
  name: 'Example Source',
  version: 3,
  contentType: 'manga',
  contentWarning: 'safe',
  domains: ['example.invalid'],
  sources: [{ key: 'en', name: 'Example Source', lang: 'en' }],
  icon: null,
  state: 'available',
  installedVersion: null,
  pkgRowId: null,
  ...o,
});

export const installPlan = (o: Partial<InstallPlan> = {}): InstallPlan => ({
  repoId: 1,
  pkgId: 'com.example.one',
  name: 'Example Source',
  version: 3,
  contentType: 'manga',
  contentWarning: 'safe',
  domains: ['example.invalid', '*.cdn.example.invalid'],
  permissions: ['net', 'storage'],
  sha256: '4be190a7c3d26f18aa00bb11cc22dd33ee44ff5566778899aabbccddeeff0011',
  sources: [{ key: 'en', name: 'Example Source', lang: 'en' }],
  signingKey: FINGERPRINT,
  extraHost: null,
  ...o,
});

export const updatePlan = (o: Partial<UpdatePlan> = {}): UpdatePlan => ({
  pkgRowId: 7,
  repoId: 1,
  pkgId: 'com.example.one',
  name: 'Example Source',
  fromVersion: 3,
  toVersion: 4,
  addedDomains: ['img.example.invalid'],
  addedPermissions: ['cookies'],
  contentWarning: null,
  keyChanged: false,
  requiresReapproval: true,
  sha256: '4be190a7c3d26f18aa00bb11cc22dd33ee44ff5566778899aabbccddeeff0011',
  ...o,
});

export const pkgRow = (o: Partial<SourcePkg> = {}): SourcePkg =>
  ({
    id: 7,
    repoId: 1,
    pkgId: 'com.example.one',
    version: 3,
    sdk: 1,
    lang: 'en',
    sha256: 'aa',
    contentType: 'manga',
    contentWarning: 'safe',
    domains: ['example.invalid'],
    permissions: ['net'],
    signingKey: FINGERPRINT,
    trustedAt: 1,
    enabled: true,
    errorCount24h: 0,
    ...o,
  }) as SourcePkg;

export const sourceInfo = (o: Partial<SourceInfo> = {}): SourceInfo => ({
  id: 70,
  pkgRowId: 7,
  key: 'en',
  name: 'Example Source',
  lang: 'en',
  homeUrl: null,
  message: null,
  pinned: false,
  contentType: 'manga',
  contentWarning: 'safe',
  enabled: true,
  ...o,
});

export const MS_HOUR = 3_600_000;

export const installInfo = (o: Partial<InstallStatusInfo> = {}): InstallStatusInfo => ({
  level: 'ok',
  remainingMs: 3 * 24 * MS_HOUR,
  installedAt: Date.UTC(2026, 10, 22, 20, 10),
  expiresAt: Date.UTC(2026, 10, 29, 20, 10),
  method: 'profile',
  ...o,
});

export const libraryItem = (o: Partial<LibraryItem> = {}): LibraryItem => ({
  id: 1,
  sourceId: 70,
  contentType: 'manga',
  remoteKey: '/series/1',
  title: 'Orbit Garden',
  coverUrl: 'https://example.invalid/covers/1.jpg',
  author: null,
  artist: null,
  description: null,
  status: 'ongoing',
  genres: [],
  updateStrategy: 'always',
  inLibrary: true,
  addedAt: 1,
  lastCheckedAt: null,
  readingMode: null,
  readerMode: null,
  unreadCount: 0,
  downloadedCount: 0,
  lastReadAt: null,
  ...o,
} as LibraryItem);

export const category = (o: Partial<Category> = {}): Category => ({ id: 1, name: 'Reading', sort: 0, hidden: false, ...o });

/** `n` library items with ids 1..n, for windowing tests. */
export const manyItems = (n: number): LibraryItem[] => Array.from({ length: n }, (_, i) => libraryItem({ id: i + 1, title: `Series ${i + 1}`, remoteKey: `/s/${i + 1}`, coverUrl: null }));

export const manga = (o: Partial<Manga> = {}): Manga => ({ ...libraryItem(), ...o }) as Manga;

export const chapter = (o: Partial<Chapter> = {}): Chapter => ({
  id: 100,
  mangaId: 1,
  remoteKey: '/c/100',
  name: 'Chapter 1',
  number: 1,
  scanlator: 'Example Group',
  uploadedAt: null,
  read: false,
  bookmark: false,
  lastPageRead: 0,
  downloaded: false,
  missing: false,
  position: 0,
  ...o,
});

/** `n` chapters, "Chapter n" is the newest (position 0), "Chapter 1" the oldest. */
export const manyChapters = (n: number, mangaId = 1): Chapter[] =>
  Array.from({ length: n }, (_, i) => chapter({ id: 1000 + n - i, mangaId, remoteKey: `/c/${n - i}`, name: `Chapter ${n - i}`, number: n - i, position: i }));

export const historyItem = (o: Partial<HistoryItem> = {}): HistoryItem => ({
  id: 1,
  chapterId: 100,
  mangaId: 1,
  sourceId: 1,
  mangaTitle: 'Orbit Garden',
  chapterName: 'Chapter 31',
  coverUrl: null,
  readAt: Date.now(),
  durationS: 120,
  ...o,
});

/** A connectivity source tests can flip: `set(false)` goes offline, `set(true)` comes back. */
export function fakeConnectivity(initial = true) {
  let online = initial;
  const listeners = new Set<(online: boolean) => void>();
  return {
    online: () => online,
    /** How many listeners are waiting: a test must wait for the one it needs before it flips the state, or the change is missed. */
    listeners: () => listeners.size,
    subscribe: (fn: (online: boolean) => void) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
    set: (value: boolean) => {
      online = value;
      for (const fn of [...listeners]) fn(value);
    },
  };
}
