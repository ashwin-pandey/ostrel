// The five ports through which core touches the outside world. Core imports nothing platform-specific.
// Definitions follow docs/superpowers/plans/2026-11-28-review-amendments-v2.md (sections D, E, K).

// ---- database -------------------------------------------------------------------------------------------------

export interface DbPort {
  /** Runs one or more statements without a result. With no params the text may hold several statements. */
  exec(sql: string, params?: readonly unknown[]): Promise<void>;
  query<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  /**
   * Runs `fn` in a transaction. Inside `fn` use ONLY the `tx` handle: calls on the outer port wait for the
   * transaction to finish. Nested `tx.transaction` calls become savepoints.
   */
  transaction<T>(fn: (tx: DbTx) => Promise<T>): Promise<T>;
}

export type DbTx = Pick<DbPort, 'exec' | 'query'> & {
  transaction<T>(fn: (tx: DbTx) => Promise<T>): Promise<T>;
};

// ---- files ----------------------------------------------------------------------------------------------------

export interface FilePort {
  read(path: string): Promise<Uint8Array>;
  /** The first `bytes` bytes of a file (or all of it if shorter): checks an image's type without loading it. */
  readHead(path: string, bytes: number): Promise<Uint8Array>;
  /** Creates missing parent directories. */
  write(path: string, data: Uint8Array): Promise<void>;
  /** Removes a file; a missing path is not an error. */
  remove(path: string): Promise<void>;
  removeRecursive(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  stat(path: string): Promise<{ size: number; mtimeMs: number; isDir: boolean } | null>;
  /** Names (not paths) of the direct children; a missing directory lists as empty. */
  list(dir: string): Promise<string[]>;
  /** Atomic replace: afterwards `to` holds the old `from` content and `from` is gone. */
  replace(from: string, to: string): Promise<void>;
  freeBytes(): Promise<number>;
}

// ---- clock ----------------------------------------------------------------------------------------------------

export interface ClockPort {
  now(): Date;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  /** Returns a function that cancels the timer. */
  setTimer(fn: () => void, ms: number): () => void;
}

// ---- secrets --------------------------------------------------------------------------------------------------

export interface SecretPort {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

// ---- http -----------------------------------------------------------------------------------------------------

/** A URL already parsed and checked by core; the adapter rebuilds the request URL from these parts. */
export type HttpUrl = { scheme: 'https'; host: string; port: number; pathAndQuery: string };

export type HttpRequest = {
  url: HttpUrl;
  method: 'GET' | 'POST' | 'HEAD';
  headers: Record<string, string>;
  body?: Uint8Array;
  timeoutMs: number;
  /** App-relative path: the adapter writes the body there and returns an empty body (images, downloads). */
  saveTo?: string;
};

export type HttpResponse = {
  status: number;
  headers: Record<string, string[]>;
  body: Uint8Array;
  /** Address actually connected to, when the platform reports it. */
  remoteAddress?: string;
};

/** Never follows redirects. Throws BlockedAddressError, HttpTimeoutError or BodyTooLargeError. */
export interface HttpPort {
  request(req: HttpRequest, opts?: { signal?: AbortSignal }): Promise<HttpResponse>;
}

export type Ports = {
  http: HttpPort;
  db: DbPort;
  files: FilePort;
  secrets: SecretPort;
  clock: ClockPort;
};

// ---- errors adapters must throw -------------------------------------------------------------------------------

export class BlockedAddressError extends Error {
  constructor(message = 'request to a blocked address') {
    super(message);
    this.name = 'BlockedAddressError';
  }
}
export class HttpTimeoutError extends Error {
  constructor(message = 'request timed out') {
    super(message);
    this.name = 'HttpTimeoutError';
  }
}
export class BodyTooLargeError extends Error {
  constructor(message = 'response body too large') {
    super(message);
    this.name = 'BodyTooLargeError';
  }
}
export class FileNotFoundError extends Error {
  constructor(path: string) {
    super(`file not found: ${path}`);
    this.name = 'FileNotFoundError';
  }
}
/** Adapters throw this when a write fails for lack of disk space (POSIX ENOSPC, NSFileWriteOutOfSpaceError). */
export class StorageFullError extends Error {
  constructor(message = 'the device storage is full') {
    super(message);
    this.name = 'StorageFullError';
  }
}
export class PathEscapeError extends Error {
  constructor(path: string) {
    super(`path escapes the storage root: ${path}`);
    this.name = 'PathEscapeError';
  }
}
