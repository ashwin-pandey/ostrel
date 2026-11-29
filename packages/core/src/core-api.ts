// THE FROZEN CORE API (task T0.6). Every UI and every adapter codes against this file.
// Changing it needs an "interface-change" commit logged in docs/status/INTERFACE_CHANGES.md and merged by the
// integration owner first. Ids are numeric row ids everywhere (see amendments, section C).
// Not frozen here: downloads and the updates feed (Phase 4). Anime is reserved (contentType 'anime') and not built.
import type { ContentType, ContentWarning, FilterDef, FilterValues, MangaStatus, NovelChapterContent, Permission, ReadingMode, SChapter, SManga, Page, SubSource, UpdateStrategy } from '@ostrel/shared';
import type { Repo, SourcePkg } from './model';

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
};

export interface RepoService {
  list(): Promise<Repo[]>;
  /** Fetches and validates the index; writes nothing. */
  preview(url: string): Promise<RepoPreview>;
  /** Stores the repository with consented_at from the clock. Never installs anything. */
  add(url: string, ack: { understood: true }): Promise<Repo>;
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
};

export type SourceUpdateInfo = { pkgRowId: number; pkgId: string; name: string; from: number; to: number; requiresReapproval: boolean };

export type SourceHealth = { pkgRowId: number; name: string; errors24h: number; lastError: string | null; lastErrorAt: number | null };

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

export type SourceMethod = 'getPopular' | 'getLatest' | 'search' | 'getFilters' | 'getMangaDetails' | 'getChapters' | 'getPages' | 'getNovelChapter' | 'getImageUrl' | 'getMangaUrl' | 'getChapterUrl' | 'settings';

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

export interface HistoryService {
  /** One row per chapter per local day; a no-op in incognito mode. */
  record(chapterId: number, durationS: number): Promise<void>;
  list(opts: { search?: string; before?: number; limit: number }): Promise<HistoryItem[]>;
  remove(historyId: number): Promise<void>;
  clear(): Promise<void>;
}

/**
 * `url` is the page url. When `imageUrl` is absent and the source implements `getImageUrl`, the image service resolves
 * it first (two-step sources); otherwise `url` is the image.
 */
export type ImageRequest = { sourceId: number; url: string; imageUrl?: string; headers?: Record<string, string> };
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
}

type Surface = { [N in keyof Core]: readonly (keyof Core[N] & string)[] };

/** Every method of every service. A compile-time check below fails if this list misses one. */
export const CORE_API_SURFACE = {
  repos: ['list', 'preview', 'add', 'refresh', 'remove'],
  sources: ['list', 'listSources', 'available', 'planInstall', 'install', 'checkUpdates', 'planUpdate', 'applyUpdate', 'setEnabled', 'setPinned', 'revoke', 'revokeAll', 'uninstall', 'health', 'invoke', 'getMangaUpdate'],
  browse: ['popular', 'latest', 'search', 'filters', 'globalSearch'],
  library: ['upsertFromSource', 'setInLibrary', 'list'],
  categories: ['list', 'create', 'rename', 'reorder', 'setHidden', 'remove'],
  manga: ['get', 'refresh', 'setReadingMode', 'url'],
  chapters: ['pages', 'novelContent', 'setRead', 'setBookmark', 'saveProgress', 'url'],
  history: ['record', 'list', 'remove', 'clear'],
  images: ['load', 'prefetch', 'pin', 'clear', 'usage'],
  settings: ['get', 'set', 'subscribe'],
  backup: ['export', 'restore'],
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
