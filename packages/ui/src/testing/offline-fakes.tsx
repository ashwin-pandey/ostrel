import { createStubCore, type Core, type CoreOverrides } from '@ostrel/core';
import { vi, type Mock } from 'vitest';
import type { ReactElement } from 'react';
import type { RenderResult } from '@testing-library/react';
import type { Platform } from '../platform/Platform';
import type { PageRef, BlockedBy, DownloadEvent, DownloadItem, OfflineSettings, QueueStatus, StorageUsage, UpdateItem, UpdateStatus } from '../offline/types';
import { OFFLINE_DEFAULTS } from '../offline/types';
import { renderWithCore } from './test-utils';

/** A stateful fake of the Phase 4 services: calls change its state and notify subscribers, like the real ones would. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyMock = Mock<(...args: any[]) => any>;
export interface FakeOffline {
  downloads: Record<keyof Core['downloads'], AnyMock>;
  updates: Record<keyof Core['updates'], AnyMock>;
  storage: Record<keyof Core['storage'], AnyMock>;
  settings: { get: AnyMock; set: AnyMock; subscribe: () => () => void };
  pageRefs: AnyMock;
  stored: Record<string, unknown>;
  emit(e: DownloadEvent): void;
  setItems(next: DownloadItem[]): void;
  setBlocked(next: BlockedBy): void;
  setFeed(next: UpdateItem[]): void;
  setUpdateStatus(next: UpdateStatus): void;
}

export function createFakeOffline(init: { items?: DownloadItem[]; blockedBy?: BlockedBy; usage?: Partial<StorageUsage>; feed?: UpdateItem[]; updateStatus?: UpdateStatus; settings?: Partial<OfflineSettings> } = {}): FakeOffline {
  let items = init.items ?? [];
  let blockedBy: BlockedBy = init.blockedBy ?? null;
  let updateStatus: UpdateStatus = init.updateStatus ?? { running: false, total: 0, done: 0, failed: 0 };
  let feed = init.feed ?? [];
  const downloadListeners = new Set<(e: DownloadEvent) => void>();
  const updateListeners = new Set<(s: UpdateStatus) => void>();
  const stored: Record<string, unknown> = { ...OFFLINE_DEFAULTS, ...init.settings };
  const usage: StorageUsage = { downloads: Math.round(1.2 * 1024 ** 3), imageCache: 320 * 1024 ** 2, database: 12 * 1024 ** 2, free: 18 * 1024 ** 3, ...init.usage };
  const status = (): QueueStatus => ({
    running: items.filter((i) => i.state === 'running').length,
    queued: items.filter((i) => i.state === 'queued').length,
    failed: items.filter((i) => i.state === 'failed').length,
    blockedBy,
  });
  const emit = (e: DownloadEvent) => downloadListeners.forEach((fn) => fn(e));

  const downloads = {
    list: vi.fn(async () => items.map((i) => ({ ...i }))),
    status: vi.fn(status),
    pause: vi.fn(() => {
      blockedBy = 'PAUSED';
      emit({ type: 'blocked', blockedBy });
    }),
    resume: vi.fn(() => {
      blockedBy = null;
      emit({ type: 'unblocked' });
    }),
    enqueue: vi.fn(async (ids: number[]) => ({ queued: ids.length, skipped: [] as { chapterId: number; reason: 'DONE' | 'QUEUED' | 'SOURCE_DISABLED' | 'NOT_FOUND' }[] })),
    retry: vi.fn(async (ids: number[]) => {
      items = items.map((i) => (ids.includes(i.chapterId) ? { ...i, state: 'queued' as const, error: null } : i));
      emit({ type: 'queued' });
    }),
    cancel: vi.fn(async (ids: number[]) => {
      items = items.filter((i) => !ids.includes(i.chapterId));
      emit({ type: 'queued' });
    }),
    delete: vi.fn(async () => undefined),
    deleteForManga: vi.fn(async () => undefined),
    deleteAll: vi.fn(async () => undefined),
    setNetwork: vi.fn(),
    estimate: vi.fn(async () => ({ bytes: null as number | null })),
    subscribe: vi.fn((fn: (e: DownloadEvent) => void) => {
      downloadListeners.add(fn);
      return () => downloadListeners.delete(fn);
    }),
  };
  const updates = {
    run: vi.fn(async () => ({ checked: 0, skipped: 0, failed: 0, newChapters: 0, stoppedBy: 'done' as const })),
    cancel: vi.fn(),
    status: vi.fn(() => updateStatus),
    subscribe: vi.fn((fn: (s: UpdateStatus) => void) => {
      updateListeners.add(fn);
      return () => updateListeners.delete(fn);
    }),
    feed: vi.fn(async (opts: { before?: number; limit: number; unreadOnly?: boolean }) => feed.filter((f) => (opts.before === undefined || f.foundAt < opts.before) && (!opts.unreadOnly || !f.read)).slice(0, opts.limit)),
  };
  const storage = {
    usage: vi.fn(async () => usage),
    clearImageCache: vi.fn(async () => undefined),
    deleteAllDownloads: vi.fn(async () => undefined),
    reconcile: vi.fn(async () => ({ removedFiles: 0, fixedRows: 0 })),
  };
  const settings = {
    get: vi.fn(async (k: string) => (k in stored ? stored[k] : k === 'hideNsfw' ? true : k === 'libraryGridColumns' ? 3 : undefined)),
    set: vi.fn(async (k: string, v: unknown) => {
      stored[k] = v;
    }),
    subscribe: () => () => undefined,
  };
  const pageRefs = vi.fn<(chapterId: number) => Promise<PageRef[]>>(async () => []);

  return {
    downloads,
    updates,
    storage,
    settings,
    pageRefs,
    stored,
    emit,
    setItems(next: DownloadItem[]) {
      items = next;
    },
    setBlocked(next: BlockedBy) {
      blockedBy = next;
    },
    setFeed(next: UpdateItem[]) {
      feed = next;
    },
    setUpdateStatus(next: UpdateStatus) {
      updateStatus = next;
      updateListeners.forEach((fn) => fn(next));
    },
  };
}

export const dl = (o: Partial<DownloadItem> = {}): DownloadItem => ({ chapterId: 1, mangaId: 1, mangaTitle: 'Orbit Garden', chapterName: 'Ch. 33', sourceName: 'Example Source', state: 'queued', pagesDone: 0, pageCount: null, bytes: 0, error: null, ...o });
export const feedItem = (o: Partial<UpdateItem> = {}): UpdateItem => ({ chapterId: 1, mangaId: 1, mangaTitle: 'Orbit Garden', coverUrl: null, chapterName: 'Ch. 48', sourceName: 'Example Source', foundAt: Date.now(), read: false, downloaded: false, ...o });

/** Renders a screen on a stub Core extended with the fake Phase 4 services (the stub does not know them yet). */
export function renderOffline(ui: ReactElement, fake: FakeOffline, opts: { overrides?: CoreOverrides; path?: string | string[]; index?: number; platform?: Partial<Platform> } = {}): RenderResult & { core: Core } {
  const base = createStubCore({ settings: fake.settings, ...(opts.overrides ?? {}) } as never);
  const chapters = { ...(base as unknown as { chapters: object }).chapters, pageRefs: fake.pageRefs };
  const core = { ...base, chapters, downloads: fake.downloads, updates: fake.updates, storage: fake.storage } as unknown as Core;
  return renderWithCore(ui, { core, ...(opts.path !== undefined ? { path: opts.path } : {}), ...(opts.index !== undefined ? { index: opts.index } : {}), ...(opts.platform ? { platform: opts.platform } : {}) });
}
