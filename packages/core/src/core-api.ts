// THE FROZEN CORE API (task T0.6). Every UI and every adapter codes against this file.
// Changing it needs an "interface-change" commit logged in docs/status/INTERFACE_CHANGES.md and merged by the
// integration owner first. Ids are numeric row ids everywhere (see amendments, section C).
// Phase 4 (downloads, updates, storage, pageRefs) was added by the T4.0 interface change. Anime is reserved (contentType 'anime') and not built.
import type { ContentType, ContentWarning, FilterDef, RepoKind, SettingDef, SourceBackend, FilterValues, MangaStatus, NovelChapterContent, PageRef, Permission, ReadingMode, SChapter, SManga, Page, SubSource, UpdateStrategy } from '@ostrel/shared';
import type { Repo, SourcePkg } from './model';
import type { JvmStatus } from './ports';

export type { PageRef };

// ---------------------------------------------------------------------------------------------------------------
// Repositories and installing sources (Phase 1)
// ---------------------------------------------------------------------------------------------------------------

export type RefreshResult = 'ok' | 'key-changed';

export type RepoPreview = {
  name: string;
  badgeLabel: string | null;
  /** Host the index was actually served from (after redirects). */
  host: string;
  /** Host the user typed. */
  requestedHost: string;
  /** True when `host` differs from `requestedHost`; the UI must warn. */
  redirected: boolean;
  sourceCount: number;
  warningCounts: Record<ContentWarning, number>;
  signingKey: string;
  /** The exact consent notice text (shared NOTICE_TEXT). */
  noticeText: string;
  /** Absent means a signed catalog. For an APK repository `signingKey` is the fingerprint of the index's own key, if it has one. */
  kind?: RepoKind;
  /** Shown only for an APK repository: the second notice (runs unsandboxed code with network access). */
  unsandboxedNoticeText?: string;
};

export interface RepoService {
  list(): Promise<Repo[]>;
  /** Fetches and validates the index; writes nothing. `opts.kind` defaults to a signed catalog. */
  preview(url: string, opts?: { kind?: RepoKind }): Promise<RepoPreview>;
  /**
   * Stores the repository with consented_at from the clock. Never installs anything. An APK repository
   * (`opts.kind: 'apk'`) also needs `ack.understoodUnsandboxed`, the tick for the second notice.
   */
  add(url: string, ack: { understood: true; understoodUnsandboxed?: true }, opts?: { kind?: RepoKind }): Promise<Repo>;
  refresh(id: number): Promise<RefreshResult>;
  remove(id: number): Promise<void>;
}

/** A sub-source (one language/site exposed by a package). */
export type SourceInfo = {
  id: number;
  pkgRowId: number;
  key: string;
  name: string;
  lang: string;
  homeUrl: string | null;
  message: string | null;
  pinned: boolean;
  contentType: ContentType;
  contentWarning: ContentWarning;
  enabled: boolean;
  /**
   * Set when the source cannot be used right now: its repository's signing key changed and the user has not trusted
   * the new key (SOURCE_SPEC section 4). Such a source stays listed so the UI can explain, but every call is refused.
   */
  blocked?: 'key-changed';
  /** Absent means `js`. */
  backend?: SourceBackend;
};

export type AvailablePackage = {
  pkgId: string;
  name: string;
  version: number;
  contentType: ContentType;
  contentWarning: ContentWarning;
  domains: string[];
  sources: SubSource[];
  icon: string | null;
  state: 'available' | 'installed' | 'update';
  installedVersion: number | null;
  /** Row id of the installed package when state is installed or update, otherwise null. */
  pkgRowId: number | null;
};

export type InstallPlan = {
  repoId: number;
  pkgId: string;
  name: string;
  version: number;
  contentType: ContentType;
  contentWarning: ContentWarning;
  domains: string[];
  permissions: Permission[];
  sha256: string;
  sources: SubSource[];
  signingKey: string;
  /** Host the package is downloaded from when it is not the repository host (shown on the install sheet). */
  extraHost: string | null;
  /** Absent means `js`. The fields below are set only for `jvm` (APK) packages. */
  backend?: SourceBackend;
  /** SHA-256 of the APK's signer certificate; becomes the pinned signing identity. */
  signerSha256?: string;
  apkSha256?: string;
  libVersion?: number;
  /** Android permissions the APK declares, for display; Ostrel grants none of them. */
  androidPermissions?: string[];
  /** `unsandboxed` for APKs: the code runs on the JVM with network access, not in the QuickJS sandbox. */
  trustTier?: 'sandboxed' | 'unsandboxed';
};

export type UpdatePlan = {
  pkgRowId: number;
  repoId: number;
  pkgId: string;
  name: string;
  fromVersion: number;
  toVersion: number;
  addedDomains: string[];
  addedPermissions: Permission[];
  contentWarning: { from: ContentWarning; to: ContentWarning } | null;
  keyChanged: boolean;
  /** True if domains or permissions widened, the content warning changed, or the key changed. */
  requiresReapproval: boolean;
  sha256: string;
  /** Absent means `js`. For `jvm`: the signer certificate of the new APK, and whether it differs from the pinned one (a hard stop). */
  backend?: SourceBackend;
  signerSha256?: string;
  signerChanged?: boolean;
  apkSha256?: string;
  /** Android permissions the new APK declares and the installed one did not (shown; Ostrel grants none). */
  addedAndroidPermissions?: string[];
};

export type SourceUpdateInfo = { pkgRowId: number; pkgId: string; name: string; from: number; to: number; requiresReapproval: boolean };

export type SourceHealth = { pkgRowId: number; name: string; errors24h: number; lastError: string | null; lastErrorAt: number | null };

export type HostState = 'seen' | 'allowed' | 'pending';
export type ContactedDomain = { host: string; count: number; lastAt: number; state: HostState };
export const JVM_HEAP_MIN_MB = 128;
export const JVM_HEAP_DEFAULT_MB = 512;
export const JVM_HEAP_MAX_MB = 1024;

/** What a source is doing for the person: working as usual, or waiting for the site to be verified (a hidden challenge page). */
export type SourceCallState = { sourceId: number; state: 'verifying' | 'working' };

export type SettingValue = string | boolean | string[];
export type SourcePreferences = { defs: SettingDef[]; values: Record<string, SettingValue> };

export interface SourceService {
  list(): Promise<SourcePkg[]>;
  listSources(): Promise<SourceInfo[]>;
  /** The index entries of one repository with their install state (for the install screen). */
  available(repoId: number): Promise<AvailablePackage[]>;
  planInstall(repoId: number, pkgId: string): Promise<InstallPlan>;
  install(plan: InstallPlan, confirm: true): Promise<SourcePkg>;
  /** At most once per 24 h unless forced. Never installs. */
  checkUpdates(opts?: { force?: boolean }): Promise<SourceUpdateInfo[]>;
  planUpdate(pkgRowId: number): Promise<UpdatePlan>;
  /**
   * `confirm: true` approves the update itself. If the verified package widens domains, permissions or the content
   * warning, it is refused with ReapprovalRequiredError unless `opts.approveWidening` is true, which the UI passes
   * only after the user has seen `plan.addedDomains`, `addedPermissions` and `contentWarning`. The widening is
   * recomputed from the verified manifest, never read from `plan`.
   */
  applyUpdate(plan: UpdatePlan, confirm: true, opts?: { approveWidening?: boolean }): Promise<SourcePkg>;
  setEnabled(pkgRowId: number, enabled: boolean): Promise<void>;
  setPinned(sourceId: number, pinned: boolean): Promise<void>;
  /** Tells when a source starts or stops waiting for a site verification (the UI can show "Verifying the site"). Returns the unsubscribe function. */
  subscribeCallState(listener: (e: SourceCallState) => void): () => void;
  /** The sources that are waiting for a site verification right now. */
  verifyingSources(): Promise<number[]>;
  /** State of the on-device JVM that runs APK sources; `unavailable` on platforms without one. */
  jvmStatus(): Promise<JvmStatus>;
  /**
   * Hosts an Android package's sources have contacted (or, in strict mode, tried to), across all its sources. `seen`: contacted,
   * not on any list; `allowed`: in the package's allowed set (the home hosts from the index and their registrable domains, or
   * approved by the user); `pending`: refused in strict mode and waiting for the user.
   */
  contactedDomains(pkgRowId: number): Promise<ContactedDomain[]>;
  /** Allows a host for one package (strict mode). Needs a plain host name; the package must be an Android extension. */
  approveHost(pkgRowId: number, host: string): Promise<void>;
  /** Takes back an approval the user gave. Hosts of the built-in allowed set cannot be revoked. */
  revokeHost(pkgRowId: number, host: string): Promise<void>;
  /** Strict mode (default off): Android packages may only reach their allowed set; other hosts are refused and listed as pending. */
  jvmStrictMode(): Promise<boolean>;
  setJvmStrictMode(on: boolean): Promise<void>;
  /** Heap limit of the on-device JVM in MB, 128 to 1024, default 512. */
  jvmHeapLimitMb(): Promise<number>;
  /** `restartNeeded` is true when the JVM is running with another limit: the new one applies at its next start. */
  setJvmHeapLimitMb(mb: number): Promise<{ restartNeeded: boolean }>;
  /** The source's own settings (for APK sources, the extension's preference screen) with their current values. */
  preferences(sourceId: number): Promise<SourcePreferences>;
  /** Validated against the definition the source supplied; an unknown key or a wrong type is refused. */
  setPreference(sourceId: number, key: string, value: SettingValue): Promise<void>;
  /** Disables the package immediately and drops trust; keeps library data. */
  revoke(pkgRowId: number): Promise<void>;
  revokeAll(): Promise<void>;
  /** Removes the package. Blocked with a clear error if library entries use it, unless keepLibrary is set. */
  uninstall(pkgRowId: number, opts?: { keepLibrary?: boolean }): Promise<void>;
  health(): Promise<SourceHealth[]>;
  /** Runs a source method in the sandbox; validated result or SourceResultError (with `partial`). */
  invoke<T>(sourceId: number, method: SourceMethod, args: unknown[]): Promise<T>;
  getMangaUpdate(sourceId: number, manga: SManga, opts: { details: boolean; chapters: boolean }): Promise<{ manga: SManga; chapters: SChapter[] }>;
}

export type SourceMethod = 'getPopular' | 'getLatest' | 'search' | 'getFilters' | 'getMangaDetails' | 'getChapters' | 'getPages' | 'getNovelChapter' | 'getImageUrl' | 'getMangaUrl' | 'getChapterUrl' | 'settings' | 'setPreference';

// ---------------------------------------------------------------------------------------------------------------
// Library, browsing and reading (Phase 3)
// ---------------------------------------------------------------------------------------------------------------

/** A library title: a manga or a novel (see `contentType`). The name is kept from the first design. */
export type Manga = {
  id: number;
  sourceId: number;
  contentType: ContentType;
  remoteKey: string;
  title: string;
  coverUrl: string | null;
  author: string | null;
  artist: string | null;
  description: string | null;
  status: MangaStatus;
  genres: string[];
  /** Whether library updates keep checking this title. */
  updateStrategy: UpdateStrategy;
  inLibrary: boolean;
  addedAt: number | null;
  lastCheckedAt: number | null;
  readingMode: ReadingMode | null;
};

export type Chapter = {
  id: number;
  mangaId: number;
  remoteKey: string;
  name: string;
  number: number | null;
  scanlator: string | null;
  uploadedAt: number | null;
  read: boolean;
  bookmark: boolean;
  lastPageRead: number;
  downloaded: boolean;
  /** Gone from the source but kept because it was read or downloaded. */
  missing: boolean;
  /** 0 is the newest chapter as returned by the source. */
  position: number;
};

export type Category = { id: number; name: string; sort: number; hidden: boolean };

export type LibraryQuery = {
  categoryId?: number | null;
  filters: { downloaded?: boolean; unread?: boolean; started?: boolean; completed?: boolean };
  sort: 'alpha' | 'lastRead' | 'latestChapter' | 'unreadCount';
  direction: 'asc' | 'desc';
  search?: string;
  hideNsfw?: boolean;
  /** Show only manga or only novels; omitted shows both. */
  contentType?: ContentType;
  /** Keep only series whose source language is listed; omitted or empty shows all languages. */
  languages?: string[];
};

export type LibraryItem = Manga & { unreadCount: number; downloadedCount: number; lastReadAt: number | null };

export interface LibraryService {
  /** Keyed by (sourceId, remote key). Updates an existing row. */
  upsertFromSource(sourceId: number, manga: SManga): Promise<Manga>;
  setInLibrary(mangaId: number, value: boolean, categoryIds?: number[]): Promise<void>;
  /** The categories a series is in, by id. */
  categoryIdsOf(mangaId: number): Promise<number[]>;
  /** Takes every series of one installed package out of the library (their records, chapters and history stay). Returns how many were in it. */
  removeAllFromSource(pkgRowId: number): Promise<number>;
  /** Puts a series that is already in the library into exactly these categories (none: only under All). Unknown categories change nothing. */
  setCategories(mangaId: number, categoryIds: number[]): Promise<void>;
  list(query: LibraryQuery): Promise<LibraryItem[]>;
}

export interface CategoryService {
  list(): Promise<Category[]>;
  create(name: string): Promise<Category>;
  rename(id: number, name: string): Promise<void>;
  reorder(ids: number[]): Promise<void>;
  setHidden(id: number, hidden: boolean): Promise<void>;
  remove(id: number): Promise<void>;
}

export type BrowsePage = { items: (Manga & { inLibrary: boolean })[]; hasNext: boolean };

export type GlobalSearchEvent =
  | { sourceId: number; status: 'ok'; items: BrowsePage['items'] }
  | { sourceId: number; status: 'error'; message: string };

export interface BrowseService {
  popular(sourceId: number, page: number): Promise<BrowsePage>;
  latest(sourceId: number, page: number): Promise<BrowsePage>;
  search(sourceId: number, page: number, query: string, filters: FilterValues): Promise<BrowsePage>;
  filters(sourceId: number): Promise<FilterDef[]>;
  /** At most 3 sources at once; one failing source yields an error event and does not stop the others. */
  globalSearch(query: string, opts?: { pinnedOnly?: boolean; concurrency?: number }): AsyncIterable<GlobalSearchEvent>;
}

export interface MangaService {
  get(mangaId: number): Promise<{ manga: Manga; chapters: Chapter[] }>;
  /** One getMangaUpdate call, written in a single transaction; a source failure keeps the old data. */
  refresh(mangaId: number, opts?: { details?: boolean; chapters?: boolean }): Promise<{ manga: Manga; chapters: Chapter[]; newCount: number }>;
  setReadingMode(mangaId: number, mode: ReadingMode | null): Promise<void>;
  /** Where to open the title in a browser (the source's getMangaUrl), or null if it has none. */
  url(mangaId: number): Promise<string | null>;
}

export interface ChapterService {
  /** Manga chapters only: image pages. Throws WrongContentTypeError for a novel. */
  pages(chapterId: number): Promise<Page[]>;
  /**
   * Phase 4. Local files first: when the chapter is downloaded and every page file exists, one `local` ref per page
   * in order (no request, no source call); otherwise `remote` refs built from `pages`. `pages` stays remote-only.
   */
  pageRefs(chapterId: number): Promise<PageRef[]>;
  /** Novel chapters only: structured text blocks. Throws WrongContentTypeError for a manga. */
  novelContent(chapterId: number): Promise<NovelChapterContent>;
  setRead(chapterIds: number[], read: boolean): Promise<void>;
  setBookmark(chapterIds: number[], bookmark: boolean): Promise<void>;
  /**
   * Marks the chapter read when page >= totalPages - 1. For novels, `page` is the block index at the top of the
   * screen and `totalPages` is the number of blocks.
   */
  saveProgress(chapterId: number, page: number, totalPages: number): Promise<void>;
  /** Where to open the chapter in a browser (the source's getChapterUrl), or null if it has none. */
  url(chapterId: number): Promise<string | null>;
}

export type HistoryItem = {
  id: number;
  chapterId: number;
  mangaId: number;
  /** The source the series belongs to; needed to load `coverUrl` through the image service. */
  sourceId: number;
  mangaTitle: string;
  chapterName: string;
  coverUrl: string | null;
  readAt: number;
  durationS: number;
};

/** One series in the history, with the chapter that was read last. */
export type HistorySeries = {
  mangaId: number;
  sourceId: number;
  mangaTitle: string;
  coverUrl: string | null;
  /** The chapter read last, and the page the person had reached in it. */
  chapterId: number;
  chapterName: string;
  lastPage: number;
  /** When that chapter was read last. */
  readAt: number;
  /** How many different chapters of the series are in the history. */
  chaptersRead: number;
  /** Time spent reading the series, summed over its history. */
  durationS: number;
};

export interface HistoryService {
  /** One row per chapter per local day; a no-op in incognito mode. */
  record(chapterId: number, durationS: number): Promise<void>;
  list(opts: { search?: string; before?: number; limit: number }): Promise<HistoryItem[]>;
  remove(historyId: number): Promise<void>;
  clear(): Promise<void>;
  /** One row per series, newest read first; `before` is the `readAt` of the last row of the previous page. */
  listBySeries(opts: { search?: string; before?: number; limit: number }): Promise<HistorySeries[]>;
  /** Removes every history entry of one series. */
  removeSeries(mangaId: number): Promise<void>;
}

/**
 * `url` is the page url. When `imageUrl` is absent and the source implements `getImageUrl`, the image service resolves
 * it first (two-step sources); otherwise `url` is the image.
 */
export type ImageRequest = {
  sourceId: number;
  url: string;
  imageUrl?: string;
  headers?: Record<string, string>;
  /** A retry of an image that failed or seems stuck: do not join a fetch that is already running, abandon it and start again. */
  fresh?: boolean;
};
export type ImageMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif';
/** `path` is app-relative; the shell turns it into a displayable URL (convertFileSrc on Capacitor). */
export type LoadedImage = { path: string; mime: ImageMime; size: number };

export interface ImageService {
  load(req: ImageRequest, signal?: AbortSignal): Promise<LoadedImage>;
  /** Low priority, bounded concurrency; failures are ignored. */
  prefetch(reqs: ImageRequest[]): void;
  /**
   * Pinned images (library covers) are never evicted. Pinning an image that is not cached yet is remembered: it is
   * pinned as soon as it is first loaded. `clear` removes files but keeps the pins.
   */
  pin(reqs: Pick<ImageRequest, 'sourceId' | 'url' | 'imageUrl'>[], pinned: boolean): Promise<void>;
  clear(): Promise<void>;
  usage(): Promise<{ bytes: number; count: number }>;
}

// ---------------------------------------------------------------------------------------------------------------
// Settings and backup
// ---------------------------------------------------------------------------------------------------------------

export type ReaderDefaults = { mode: ReadingMode; showPageNumber: boolean; keepAwake: boolean; cropBorders: boolean; doubleTapZoom: boolean };

export type NovelReaderDefaults = {
  fontSize: number;
  lineHeight: number;
  fontFamily: 'serif' | 'sans' | 'mono';
  theme: 'light' | 'sepia' | 'dark' | 'black';
  margin: number;
  align: 'left' | 'justify';
};

export type SettingsMap = {
  hideNsfw: boolean;
  incognito: boolean;
  incognitoSavesProgress: boolean;
  libraryGridColumns: number;
  readerDefaults: ReaderDefaults;
  novelReaderDefaults: NovelReaderDefaults;
  /** Owner toggle: show the install-status screen (sideloaded builds only; off by default). */
  installStatusVisible: boolean;
  /** Downloads wait for an unmetered connection (default true). */
  downloadWifiOnly: boolean;
  /** Downloads block when their total would pass this many bytes (default 5 GiB); lowering it never deletes anything. */
  downloadCapBytes: number;
  /** Size cap of the image cache in bytes (default 500 MB); pinned library covers may exceed it. */
  imageCacheCapBytes: number;
  /** Delete a downloaded chapter's files once it is read, unless it is bookmarked (default false). */
  deleteReadDownloads: boolean;
  /** Library updates skip completed and cancelled series (default true). */
  updateSkipCompleted: boolean;
  /** Series in these categories are never checked by library updates. */
  updateExcludedCategoryIds: number[];
  /** When the last library update run checked at least one series; null before the first. */
  lastUpdateRunAt: number | null;
  /** The languages shown on the Sources tab, by code (for example `en`); null shows every language. */
  sourceLanguages: string[] | null;
};
export type SettingKey = keyof SettingsMap;

export interface SettingsService {
  get<K extends SettingKey>(key: K): Promise<SettingsMap[K]>;
  set<K extends SettingKey>(key: K, value: SettingsMap[K]): Promise<void>;
  subscribe<K extends SettingKey>(key: K, fn: (value: SettingsMap[K]) => void): () => void;
}

export type RestoreResult = {
  library: number;
  categories: number;
  history: number;
  /** Repositories from the backup. They are NOT added: the user re-adds each through the consent flow. */
  pendingRepos: { url: string; name: string }[];
};

export interface BackupService {
  /** Library, categories, history and the repository URL list. Never content, never cached images. */
  export(): Promise<Uint8Array>;
  /** Never installs sources and never skips consent. */
  restore(data: Uint8Array): Promise<RestoreResult>;
}

// ---------------------------------------------------------------------------------------------------------------
// Downloads, updates and storage (Phase 4)
// ---------------------------------------------------------------------------------------------------------------

export type QueueStatus = { running: number; queued: number; failed: number; blockedBy: null | 'PAUSED' | 'OFFLINE' | 'WIFI_ONLY' | 'STORAGE_FULL' | 'CAP_REACHED' };

export type DownloadItem = {
  chapterId: number;
  mangaId: number;
  mangaTitle: string;
  chapterName: string;
  sourceName: string;
  state: 'queued' | 'running' | 'done' | 'failed';
  pagesDone: number;
  pageCount: number | null;
  bytes: number;
  error: string | null;
};

export type DownloadEvent = { type: 'queued' | 'progress' | 'done' | 'failed' | 'blocked' | 'unblocked'; chapterId?: number; blockedBy?: QueueStatus['blockedBy'] };

export type EnqueueSkipReason = 'DONE' | 'QUEUED' | 'SOURCE_DISABLED' | 'NOT_FOUND';

/** Nothing downloads without an explicit user action: new chapters are never queued automatically. */
export interface DownloadService {
  enqueue(chapterIds: number[], opts?: { priority?: number }): Promise<{ queued: number; skipped: { chapterId: number; reason: EnqueueSkipReason }[] }>;
  /** Queue and history rows with progress. */
  list(): Promise<DownloadItem[]>;
  status(): QueueStatus;
  pause(): void;
  /** Also re-checks free space and the cap after a STORAGE_FULL or CAP_REACHED block. */
  resume(): void;
  /** Removes rows and partial files; finished pages of a done chapter are deleted too. */
  cancel(chapterIds: number[]): Promise<void>;
  retry(chapterIds: number[]): Promise<void>;
  /** Downloaded files and rows; `chapter.downloaded` becomes 0. */
  delete(chapterIds: number[]): Promise<void>;
  deleteForManga(mangaId: number): Promise<void>;
  deleteAll(): Promise<void>;
  /** Pushed by the shell (core has no network port): `unmetered` is true for Wi-Fi and ethernet. */
  setNetwork(state: { online: boolean; unmetered: boolean }): void;
  /** Average bytes per downloaded chapter times the count; null when nothing has been downloaded yet. */
  estimate(chapterIds: number[]): Promise<{ bytes: number | null }>;
  subscribe(fn: (e: DownloadEvent) => void): () => void;
}

export type UpdateRunOptions = { trigger: 'open' | 'manual' | 'background'; categoryIds?: number[]; maxSeries?: number; budgetMs?: number; signal?: AbortSignal };
export type UpdateRunResult = { checked: number; skipped: number; failed: number; newChapters: number; stoppedBy: 'done' | 'cancelled' | 'budget' | 'offline' };
export type UpdateStatus = { running: boolean; total: number; done: number; failed: number };
export type UpdateItem = {
  chapterId: number;
  mangaId: number;
  mangaTitle: string;
  coverUrl: string | null;
  chapterName: string;
  sourceName: string;
  foundAt: number;
  read: boolean;
  downloaded: boolean;
};

export interface UpdateService {
  /** A second call while a run is active returns the same promise. */
  run(opts?: UpdateRunOptions): Promise<UpdateRunResult>;
  cancel(): void;
  status(): UpdateStatus;
  subscribe(fn: (s: UpdateStatus) => void): () => void;
  /** New chapters of library series, newest first; `before` is a `foundAt` cursor; `unreadOnly` leaves out the chapters already read. */
  feed(opts: { before?: number; limit: number; unreadOnly?: boolean }): Promise<UpdateItem[]>;
}

export interface StorageService {
  usage(): Promise<{ downloads: number; imageCache: number; database: number; free: number }>;
  /** Keeps pinned library covers. */
  clearImageCache(): Promise<void>;
  deleteAllDownloads(): Promise<void>;
  reconcile(): Promise<{ removedFiles: number; fixedRows: number }>;
}

// ---------------------------------------------------------------------------------------------------------------
// The whole API
// ---------------------------------------------------------------------------------------------------------------

export interface Core {
  repos: RepoService;
  sources: SourceService;
  browse: BrowseService;
  library: LibraryService;
  categories: CategoryService;
  manga: MangaService;
  chapters: ChapterService;
  history: HistoryService;
  images: ImageService;
  settings: SettingsService;
  backup: BackupService;
  downloads: DownloadService;
  updates: UpdateService;
  storage: StorageService;
}

type Surface = { [N in keyof Core]: readonly (keyof Core[N] & string)[] };

/** Every method of every service. A compile-time check below fails if this list misses one. */
export const CORE_API_SURFACE = {
  repos: ['list', 'preview', 'add', 'refresh', 'remove'],
  sources: ['list', 'listSources', 'available', 'planInstall', 'install', 'checkUpdates', 'planUpdate', 'applyUpdate', 'setEnabled', 'setPinned', 'jvmStatus', 'subscribeCallState', 'verifyingSources', 'preferences', 'setPreference', 'contactedDomains', 'approveHost', 'revokeHost', 'jvmStrictMode', 'setJvmStrictMode', 'jvmHeapLimitMb', 'setJvmHeapLimitMb', 'revoke', 'revokeAll', 'uninstall', 'health', 'invoke', 'getMangaUpdate'],
  browse: ['popular', 'latest', 'search', 'filters', 'globalSearch'],
  library: ['upsertFromSource', 'setInLibrary', 'categoryIdsOf', 'setCategories', 'removeAllFromSource', 'list'],
  categories: ['list', 'create', 'rename', 'reorder', 'setHidden', 'remove'],
  manga: ['get', 'refresh', 'setReadingMode', 'url'],
  chapters: ['pages', 'pageRefs', 'novelContent', 'setRead', 'setBookmark', 'saveProgress', 'url'],
  history: ['record', 'list', 'remove', 'clear', 'listBySeries', 'removeSeries'],
  images: ['load', 'prefetch', 'pin', 'clear', 'usage'],
  settings: ['get', 'set', 'subscribe'],
  backup: ['export', 'restore'],
  downloads: ['enqueue', 'list', 'status', 'pause', 'resume', 'cancel', 'retry', 'delete', 'deleteForManga', 'deleteAll', 'setNetwork', 'estimate', 'subscribe'],
  updates: ['run', 'cancel', 'status', 'subscribe', 'feed'],
  storage: ['usage', 'clearImageCache', 'deleteAllDownloads', 'reconcile'],
} as const satisfies Surface;

type MissingFromSurface = { [N in keyof Core]: Exclude<keyof Core[N], (typeof CORE_API_SURFACE)[N][number]> }[keyof Core];
// Compile error here means a method was added to a service without listing it in CORE_API_SURFACE.
export type SurfaceIsComplete = [MissingFromSurface] extends [never] ? true : never;
export const surfaceIsComplete: SurfaceIsComplete = true;

// ---------------------------------------------------------------------------------------------------------------
// Stubs: every unimplemented method throws NotImplementedError naming itself.
// ---------------------------------------------------------------------------------------------------------------

export class NotImplementedError extends Error {
  constructor(path: string) {
    super(`${path} is not implemented yet`);
    this.name = 'NotImplementedError';
  }
}

export type CoreOverrides = { [N in keyof Core]?: Partial<Core[N]> };

/** A full Core where only the given methods work. For UI tests and for the not-yet-built services. */
export function createStubCore(overrides: CoreOverrides = {}): Core {
  const core: Record<string, unknown> = {};
  for (const ns of Object.keys(CORE_API_SURFACE) as (keyof Core)[]) {
    const given = (overrides[ns] ?? {}) as Record<string, unknown>;
    core[ns] = new Proxy(given, {
      get: (target, prop) => {
        if (typeof prop !== 'string') return undefined;
        if (prop in target) return target[prop];
        return () => {
          throw new NotImplementedError(`core.${ns}.${prop}`);
        };
      },
    });
  }
  return core as unknown as Core;
}
