import type { Core } from '@ostrel/core';
import { useCore } from '../shell/CoreProvider';

// The Phase 4 part of the Core API, exactly as the plan defines it (docs/superpowers/plans/2026-11-29-phase-4-offline-updates.md,
// "Core API additions"). T4.0 (session B) adds these to `@ostrel/core`; until it is on main they are mirrored here so the
// screens can be built and tested against the contract. TODO(T4.0 merged): delete this file's types, import them from
// `@ostrel/core`, and make `useOffline` return `useCore()` directly.

export type PageRef = { kind: 'remote'; sourceId: number; url: string; imageUrl?: string; headers?: Record<string, string> } | { kind: 'local'; path: string; mime: string };
export type BlockedBy = null | 'PAUSED' | 'OFFLINE' | 'WIFI_ONLY' | 'STORAGE_FULL' | 'CAP_REACHED';
export type QueueStatus = { running: number; queued: number; failed: number; blockedBy: BlockedBy };
export type DownloadItem = { chapterId: number; mangaId: number; mangaTitle: string; chapterName: string; sourceName: string; state: 'queued' | 'running' | 'done' | 'failed'; pagesDone: number; pageCount: number | null; bytes: number; error: string | null };
export type DownloadEvent = { type: 'queued' | 'progress' | 'done' | 'failed' | 'blocked' | 'unblocked'; chapterId?: number; blockedBy?: BlockedBy };
export type EnqueueResult = { queued: number; skipped: { chapterId: number; reason: 'DONE' | 'QUEUED' | 'SOURCE_DISABLED' | 'NOT_FOUND' }[] };
export type UpdateRunOptions = { trigger: 'open' | 'manual' | 'background'; categoryIds?: number[]; maxSeries?: number; budgetMs?: number; signal?: AbortSignal };
export type UpdateRunResult = { checked: number; skipped: number; failed: number; newChapters: number; stoppedBy: 'done' | 'cancelled' | 'budget' | 'offline' };
export type UpdateStatus = { running: boolean; total: number; done: number; failed: number };
export type UpdateItem = { chapterId: number; mangaId: number; mangaTitle: string; coverUrl: string | null; chapterName: string; sourceName: string; foundAt: number; read: boolean; downloaded: boolean };
export type StorageUsage = { downloads: number; imageCache: number; database: number; free: number };

export interface OfflineCore {
  downloads: {
    enqueue(chapterIds: number[], opts?: { priority?: number }): Promise<EnqueueResult>;
    list(): Promise<DownloadItem[]>;
    status(): QueueStatus;
    pause(): void;
    resume(): void;
    cancel(chapterIds: number[]): Promise<void>;
    retry(chapterIds: number[]): Promise<void>;
    delete(chapterIds: number[]): Promise<void>;
    deleteForManga(mangaId: number): Promise<void>;
    deleteAll(): Promise<void>;
    setNetwork(state: { online: boolean; unmetered: boolean }): void;
    estimate(chapterIds: number[]): Promise<{ bytes: number | null }>;
    subscribe(fn: (e: DownloadEvent) => void): () => void;
  };
  updates: {
    run(opts?: UpdateRunOptions): Promise<UpdateRunResult>;
    cancel(): void;
    status(): UpdateStatus;
    subscribe(fn: (s: UpdateStatus) => void): () => void;
    feed(opts: { before?: number; limit: number }): Promise<UpdateItem[]>;
  };
  storage: {
    usage(): Promise<StorageUsage>;
    clearImageCache(): Promise<void>;
    deleteAllDownloads(): Promise<void>;
    reconcile(): Promise<{ removedFiles: number; fixedRows: number }>;
  };
  chapters: { pageRefs(chapterId: number): Promise<PageRef[]> };
}

/** The Core with the Phase 4 services. */
export const useOffline = (): Core & OfflineCore => useCore() as unknown as Core & OfflineCore;

/** Settings keys Phase 4 adds to the `SettingsMap` (T4.0); typed loosely until then. */
export type OfflineSettings = { downloadWifiOnly: boolean; downloadCapBytes: number; imageCacheCapBytes: number; deleteReadDownloads: boolean };
export const OFFLINE_DEFAULTS: OfflineSettings = { downloadWifiOnly: true, downloadCapBytes: 5_368_709_120, imageCacheCapBytes: 524_288_000, deleteReadDownloads: false };
