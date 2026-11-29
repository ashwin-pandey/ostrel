// The ports through which core touches the outside world: five required, plus the optional JvmPort (decision D8). Core imports nothing platform-specific.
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

/** A URL already parsed and checked by core; the adapter rebuilds the request URL from these parts. `http` (port 80) is
 * only produced for Android extensions under the public policy (decision D8); an adapter that does not support it must refuse it. */
export type HttpUrl = { scheme: 'https' | 'http'; host: string; port: number; pathAndQuery: string };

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

// ---- jvm (optional, decision D8) ------------------------------------------------------------------------------

export type JvmStatus = {
  state: 'unavailable' | 'stopped' | 'starting' | 'running' | 'error';
  /** Heap limit the VM was started with, when running. */
  heapLimitMb?: number;
  /** Calls the jar takes at once (`maxCalls` from its `ready`); core keeps its own queue inside it. Absent: 4. */
  maxCalls?: number;
  /** Changes with every launch of the VM; core uses it to send stored extension preferences again after a restart. */
  launchId?: string;
  /** Plain-language reason for `unavailable` or `error`. No addresses, no ports, no tokens. */
  detail?: string;
};

/** What the host read from an installed APK. The signer certificate is taken from the APK, never from the repository. */
export type JvmInstalled = {
  pkg: string;
  versionCode: number;
  libVersion: number;
  signerSha256: string;
  androidPermissions?: string[];
  sources: { key: string; name: string; lang: string; homeUrl?: string }[];
};

export type JvmCall = {
  pkg: string;
  /** The extension's own source id when the package holds several sources. */
  sourceKey?: string;
  /** Identifies this call; the JVM puts it on every network request it makes for the call, so core can count them against the call's budget. */
  callId?: string;
  method: string;
  args: unknown[];
  /** The adapter stops the work inside the JVM when this elapses (a stuck JVM thread cannot be killed like a worker). */
  budgetMs?: number;
};

/** A request the JVM wants made. Core answers it through the gateway; the JVM never opens its own connection. */
export type JvmNetRequest = { callId?: string; sourceKey?: string; pkg: string; method: string; url: string; headers: Record<string, string>; body?: Uint8Array };
/**
 * `body` holds responses up to 64 KiB. A larger body is written by core to an app-relative file (`jvm-net/<name>`) and
 * returned as `bodyPath` with an empty `body`; the adapter hands the file to the JVM and deletes it, and core removes
 * leftovers when it starts.
 */
export type JvmNetResponse = { status: number; headers: Record<string, string[]>; body?: Uint8Array; bodyPath?: string };

/** Fetch one image through the extension, so that its interceptors (rewrite, descramble) run. */
export type JvmImageRequest = { pkg: string; sourceKey?: string; callId?: string; url: string; headers: Record<string, string>; budgetMs?: number };
/** `path` is app-relative: the adapter turns the jar's file name into a path core's FilePort can read. Core takes the file over. `mime` is a claim; core checks the bytes. */
export type JvmImageResult = { path: string; mime: string };
export type JvmNetHandler = (req: JvmNetRequest, opts: { signal: AbortSignal }) => Promise<JvmNetResponse>;

export type JvmCookie = { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly?: boolean; /** Milliseconds since the epoch, or null for a session cookie. */ expires: number | null };

/**
 * Events from the extension WebView bridge (anti-bot pages). `solved` carries the cookies the user's solved challenge
 * produced (already filtered by the host's policy); core stores them in that source's jar. The listener may return a
 * promise: the host waits for it before it tells the JVM to retry, so the retry already carries the cookies.
 */
export type JvmWebViewEvent =
  /**
   * A challenge solve began or ended for a running call (`callId` is core's own call id): the adapter relays the host's `web.opened`
   * as `started` and `web.done`, `web.err` or a closed view as `ended`. Core stops the call's own clock while it lasts.
   */
  | { kind: 'solve'; callId: string; state: 'started' | 'ended' }
  | { kind: 'solved'; pkg: string; sourceKey?: string; url: string; cookies: JvmCookie[] } | { kind: string; pkg?: string; sourceKey?: string; url?: string; data?: unknown };

/**
 * The on-device JVM that runs Android extensions. The channel to it (address, port, token) is private to the adapter:
 * nothing here takes a URL, so core's private-address rule is untouched. Adapters: Swift plugin (iOS), later Kotlin.
 */
export interface JvmPort {
  status(): Promise<JvmStatus>;
  /** `heapLimitMb` is the user's setting (128 to 1024); the adapter clamps it again. */
  start(opts?: { heapLimitMb?: number }): Promise<void>;
  stop(): Promise<void>;
  /**
   * Reads an APK in app storage (`path` is app-relative) and reports what it is: package, versionCode, the signer
   * certificate and the Android permissions it declares. Runs none of its code and installs nothing; core calls it
   * before the user decides, and again before installing.
   */
  inspectApk(req: { path: string }): Promise<JvmInstalled>;
  /** Reads and installs an APK that is already in app storage (`path` is app-relative). Does not decide trust. */
  installApk(req: { path: string; sha256: string; /** The package id from the index; the adapter cannot derive it from the file. */ pkg: string }): Promise<JvmInstalled>;
  uninstallApk(pkg: string): Promise<void>;
  /**
   * Rejects with an error whose `code` is `'unsupported'` when the runtime has no image call; core then falls back to
   * fetching the image through the gateway.
   */
  fetchImage(req: JvmImageRequest, opts?: { signal?: AbortSignal }): Promise<JvmImageResult>;
  call(req: JvmCall, opts?: { signal?: AbortSignal }): Promise<unknown>;
  /** Core installs the handler that answers the JVM's network requests; `null` removes it. */
  setNetworkHandler(handler: JvmNetHandler | null): void;
  /** Returns a function that removes the listener. */
  onWebViewEvent(listener: (event: JvmWebViewEvent) => void | Promise<void>): () => void;
}

// ---- database encryption (optional, decision D9) --------------------------------------------------------------

export type DbInspection =
  | { kind: 'missing' }
  /** A file that does not open: no key, a wrong key, or damage. */
  | { kind: 'unreadable' }
  /** `integrity` is the answer of `PRAGMA integrity_check`; `tables` the row count of every table; `userVersion` the `user_version`. */
  | { kind: 'plain' | 'encrypted'; integrity: string; tables: Record<string, number>; userVersion: number };

/**
 * Everything about the database file and its key that needs native code. **The key never crosses this interface**: the
 * adapter generates it, keeps it in the Keychain and uses it itself. Core decides what to do (see `db/encrypt.ts`).
 */
export interface DbCryptoPort {
  /** Whether a database key is stored. */
  keyState(): Promise<'present' | 'absent'>;
  /** Makes a new random key and stores it, replacing any old one. */
  createKey(): Promise<void>;
  /** Forgets the key. */
  deleteKey(): Promise<void>;
  /** What is at `path` (app-relative); an encrypted file is opened with the stored key. */
  inspect(path: string): Promise<DbInspection>;
  /** Writes an encrypted copy of the plain database at `from` to `to` with the stored key. `to` must not exist. */
  exportEncrypted(from: string, to: string): Promise<void>;
}

export type Ports = {
  http: HttpPort;
  db: DbPort;
  files: FilePort;
  secrets: SecretPort;
  clock: ClockPort;
  /** Present only on platforms that can run Android extensions. */
  jvm?: JvmPort;
  /** Present only where the database file is encrypted with a key held by the platform. */
  dbCrypto?: DbCryptoPort;
};

// ---- errors adapters must throw -------------------------------------------------------------------------------

export class BlockedAddressError extends Error {
  constructor(message = 'request to a blocked address') {
    super(message);
    this.name = 'BlockedAddressError';
  }
}
/** The platform cannot make this request because the address is not https (iOS blocks plain http for now). */
export class InsecureAddressError extends Error {
  constructor(message = 'plain http is not supported on this device yet') {
    super(message);
    this.name = 'InsecureAddressError';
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
