import type { Core, QueueStatus } from '@ostrel/core';
import { useCore } from '../shell/CoreProvider';

export type { DownloadEvent, DownloadItem, PageRef, QueueStatus, UpdateItem, UpdateRunOptions, UpdateRunResult, UpdateStatus } from '@ostrel/core';
export type BlockedBy = QueueStatus['blockedBy'];
export type StorageUsage = Awaited<ReturnType<Core['storage']['usage']>>;

/** The Core, with the Phase 4 services (downloads, updates, storage) and `chapters.pageRefs`. */
export const useOffline = (): Core => useCore();

/** The Phase 4 settings and their defaults (the same as core's), for screens that show a value before it has loaded. */
export type OfflineSettings = { downloadWifiOnly: boolean; downloadCapBytes: number; imageCacheCapBytes: number; deleteReadDownloads: boolean };
export const OFFLINE_DEFAULTS: OfflineSettings = { downloadWifiOnly: true, downloadCapBytes: 5_368_709_120, imageCacheCapBytes: 524_288_000, deleteReadDownloads: false };
