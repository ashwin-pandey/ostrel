/** Abort signal handed to host functions; aborted when the call ends early. */
export interface HostSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
}

export interface HostCallContext {
  signal: HostSignal;
}

/**
 * A host function. Arguments and the result cross the sandbox boundary as JSON,
 * so binary data must be encoded (for example base64) by the host API.
 */
export type HostFn = (ctx: HostCallContext, ...args: any[]) => unknown; // eslint-disable-line @typescript-eslint/no-explicit-any

/** The capabilities a source may use, as `{ namespace: { fn } }`. Only what is listed exists in the sandbox. */
export type HostApi = Record<string, Record<string, HostFn>>;

export interface Limits {
  /** QuickJS heap limit. */
  memoryBytes: number;
  /** Guest CPU time per call (time awaiting the host is not counted). */
  cpuMs: number;
  /** QuickJS stack limit; must be 256 KB or lower (spike decision 7). */
  stackBytes: number;
}

export const DEFAULT_LIMITS: Limits = { memoryBytes: 32 * 1024 * 1024, cpuMs: 20_000, stackBytes: 256 * 1024 };

/** Largest serialized return value accepted from a source call (UTF-16 code units of the JSON text). */
export const MAX_RESULT_CHARS = 10 * 1024 * 1024;

/** Methods of `Source` that may be invoked from outside. */
export const SOURCE_METHODS = ['getPopular', 'getLatest', 'search', 'getFilters', 'getMangaDetails', 'getChapters', 'getPages', 'getNovelChapter', 'getImageUrl', 'getMangaUrl', 'getChapterUrl', 'settings', 'setPreference'] as const;
