// Typed errors of the source services. Every error has a stable `code` so UI and tests never match on messages.

export class BadUrlError extends Error {
  readonly code = 'BAD_URL';
  readonly userMessage = 'This is not a valid https address.';
  constructor(message = 'not a valid https address') {
    super(message);
    this.name = 'BadUrlError';
  }
}

export class RepoExistsError extends Error {
  readonly code = 'REPO_EXISTS';
  constructor(message = 'this repository is already added') {
    super(message);
    this.name = 'RepoExistsError';
  }
}

export class RepoNotFoundError extends Error {
  readonly code = 'REPO_NOT_FOUND';
  constructor(id: number | null) {
    super(id === null ? 'this package no longer has a repository' : `no repository with id ${id}`);
    this.name = 'RepoNotFoundError';
  }
}

export class ConsentRequiredError extends Error {
  readonly code = 'CONSENT_REQUIRED';
  constructor(message = 'the notice must be acknowledged before a repository is added') {
    super(message);
    this.name = 'ConsentRequiredError';
  }
}

export type RepoFetchCode = 'NOT_FOUND' | 'HTTP_STATUS' | 'NETWORK' | 'TOO_MANY_REDIRECTS' | 'DOWNGRADE';

const REPO_FETCH_MESSAGES: Record<RepoFetchCode, string> = {
  NOT_FOUND: 'Nothing was found at this address. Try the address that ends in index.min.json.',
  HTTP_STATUS: 'The repository answered with an error. Check the address, or try again later.',
  NETWORK: 'Could not reach the repository. Check the address and your connection.',
  TOO_MANY_REDIRECTS: 'This address sends you around in circles, so it was not followed.',
  DOWNGRADE: 'This address forwards to an unencrypted page, which is refused.',
};

export class RepoFetchError extends Error {
  readonly code: RepoFetchCode;
  /** A short sentence for the person using the app; `message` keeps the technical text for the log. */
  readonly userMessage: string;
  constructor(code: RepoFetchCode, message: string) {
    super(message);
    this.name = 'RepoFetchError';
    this.code = code;
    this.userMessage = REPO_FETCH_MESSAGES[code];
  }
}

export type PackageErrorCode = 'NOT_ZIP' | 'TOO_BIG' | 'TOO_MANY_ENTRIES' | 'BAD_NAME' | 'CODE_TOO_BIG' | 'MISSING_FILE';

/** The package archive itself is unacceptable (see amendments B for the limits). */
export class PackageError extends Error {
  readonly code: PackageErrorCode;
  constructor(code: PackageErrorCode, message: string) {
    super(message);
    this.name = 'PackageError';
    this.code = code;
  }
}

export type PackageVerifyCode = 'HASH_MISMATCH' | 'BAD_SIGNATURE' | 'MANIFEST_INVALID' | 'MANIFEST_MISMATCH' | 'SIGNER_MISMATCH';

/** The package bytes do not match what the (pinned, signed) index promised. */
export class PackageVerifyError extends Error {
  readonly code: PackageVerifyCode;
  constructor(code: PackageVerifyCode, message: string) {
    super(message);
    this.name = 'PackageVerifyError';
    this.code = code;
  }
}

export class PackageNotFoundError extends Error {
  readonly code = 'PACKAGE_NOT_FOUND';
  constructor(pkgId: string) {
    super(`the repository does not list ${pkgId}`);
    this.name = 'PackageNotFoundError';
  }
}

export class UnsupportedSdkError extends Error {
  readonly code = 'UNSUPPORTED_SDK';
  constructor(sdk: number) {
    super(`this package needs source SDK ${sdk}, which this app does not support`);
    this.name = 'UnsupportedSdkError';
  }
}

export class PackageHostError extends Error {
  readonly code = 'PACKAGE_HOST';
  constructor(host: string) {
    super(`package host ${host} is neither the repository host nor listed by the repository`);
    this.name = 'PackageHostError';
  }
}

export class DowngradeError extends Error {
  readonly code = 'DOWNGRADE';
  constructor(message = 'this version is not newer than the installed one') {
    super(message);
    this.name = 'DowngradeError';
  }
}

export class AlreadyInstalledError extends Error {
  readonly code = 'ALREADY_INSTALLED';
  constructor(message = 'this package is already installed; update it instead') {
    super(message);
    this.name = 'AlreadyInstalledError';
  }
}

export class PlanConsumedError extends Error {
  readonly code = 'PLAN_CONSUMED';
  constructor(message = 'this plan was already used or has expired; plan again') {
    super(message);
    this.name = 'PlanConsumedError';
  }
}

export class RepoKeyChangedError extends Error {
  readonly code = 'REPO_KEY_CHANGED';
  constructor(message = 'the repository now serves a different signing key') {
    super(message);
    this.name = 'RepoKeyChangedError';
  }
}

export class NotTrustedError extends Error {
  readonly code = 'NOT_TRUSTED';
  constructor(message = 'this package is not trusted; reinstall it to approve it again') {
    super(message);
    this.name = 'NotTrustedError';
  }
}

export class UninstallBlockedError extends Error {
  readonly code = 'UNINSTALL_BLOCKED';
  constructor(readonly libraryRows: number) {
    super(`${libraryRows} library entries use this package`);
    this.name = 'UninstallBlockedError';
  }
}

export class PkgNotFoundError extends Error {
  readonly code = 'PKG_NOT_FOUND';
  constructor(id: number) {
    super(`no installed package with id ${id}`);
    this.name = 'PkgNotFoundError';
  }
}

export class NoRunnerError extends Error {
  readonly code = 'NO_RUNNER';
  constructor() {
    super('no source runner is configured: pass `runner` to createCore to run sources');
    this.name = 'NoRunnerError';
  }
}

export class SourceNotFoundError extends Error {
  readonly code = 'SOURCE_NOT_FOUND';
  constructor(id: number) {
    super(`no source with id ${id}`);
    this.name = 'SourceNotFoundError';
  }
}

/** The source is disabled, revoked or not trusted. */
export class SourceDisabledError extends Error {
  readonly code = 'SOURCE_DISABLED';
  constructor(message = 'this source is disabled or not trusted') {
    super(message);
    this.name = 'SourceDisabledError';
  }
}

/** `getPages` is for manga sources and `getNovelChapter` for novel sources (amendments M3). */
export class WrongContentTypeError extends Error {
  readonly code = 'WRONG_CONTENT_TYPE';
  constructor(method: string, contentType: string) {
    super(`${method} is not available for a ${contentType} source`);
    this.name = 'WrongContentTypeError';
  }
}

/**
 * Why the app itself refused a request an Android extension made. The extension only sees a failed connection and reports its
 * own vague message, so core carries the reason on the `SourceError` code.
 */
export type SourceRefusalCode = 'BLOCKED_PRIVATE' | 'BLOCKED_STRICT' | 'INSECURE_ADDRESS' | 'DOWNGRADE';
export const SOURCE_REFUSAL_CODES: ReadonlySet<string> = new Set<SourceRefusalCode>(['BLOCKED_PRIVATE', 'BLOCKED_STRICT', 'INSECURE_ADDRESS', 'DOWNGRADE']);

/**
 * The Android extension runtime was stopped or lost and cannot be created again inside this app process: nothing runs until the
 * person closes and reopens the app. Carried on the `SourceError` code (and on the error of the runtime's `start`).
 */
export const RESTART_NEEDED_CODE = 'RESTART_NEEDED';
export const RESTART_NEEDED_MESSAGE = 'Close and reopen Ostrel to use Android extensions.';

/** True when the error, or one of its causes, says the runtime needs the app to be reopened. */
export function needsRestart(e: unknown): boolean {
  let current: unknown = e;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth++) {
    if ((current as { code?: unknown }).code === RESTART_NEEDED_CODE) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/** A source call failed inside the sandbox or the gateway. Carries what the source logged during the call. */
export class SourceError extends Error {
  readonly code: string;
  readonly causeName: string;
  readonly logs: readonly string[];
  constructor(message: string, opts: { code?: string; causeName?: string; logs?: readonly string[]; cause?: unknown } = {}) {
    super(message, opts.cause === undefined ? undefined : { cause: opts.cause });
    this.name = 'SourceError';
    this.code = opts.code ?? 'SOURCE_ERROR';
    this.causeName = opts.causeName ?? 'Error';
    this.logs = opts.logs ?? [];
  }
}

/** The source returned data that does not match the schema. `partial` holds the items that did validate. */
export class SourceResultError extends Error {
  readonly code = 'SOURCE_RESULT';
  readonly partial: unknown[];
  readonly dropped: number;
  constructor(message: string, partial: unknown[] = [], dropped = 0) {
    super(message);
    this.name = 'SourceResultError';
    this.partial = partial;
    this.dropped = dropped;
  }
}

/** The update widens domains, permissions or the content warning, and the caller did not pass `approveWidening: true`. */
export class ReapprovalRequiredError extends Error {
  readonly code = 'REAPPROVAL_REQUIRED';
  readonly addedDomains: string[];
  readonly addedPermissions: string[];
  readonly contentWarningChanged: boolean;
  /** Only for Android extensions. */
  readonly addedAndroidPermissions: string[];
  constructor(widening: { addedDomains: string[]; addedPermissions: string[]; contentWarningChanged: boolean; addedAndroidPermissions?: string[] }) {
    super('this update widens what the source may do and needs the user\'s explicit approval');
    this.name = 'ReapprovalRequiredError';
    this.addedDomains = widening.addedDomains;
    this.addedPermissions = widening.addedPermissions;
    this.contentWarningChanged = widening.contentWarningChanged;
    this.addedAndroidPermissions = widening.addedAndroidPermissions ?? [];
  }
}

/** The device has no JVM adapter, so Android extensions cannot be installed or run here. */
export class JvmUnavailableError extends Error {
  readonly code = 'JVM_UNAVAILABLE';
  constructor(message = 'this device cannot run Android extensions') {
    super(message);
    this.name = 'JvmUnavailableError';
  }
}

/** The APK is signed by a different certificate than the one pinned for this package: a hard stop, never an approvable widening. */
export class SignerChangedError extends Error {
  readonly code = 'SIGNER_CHANGED';
  constructor(message = 'the extension is signed by a different certificate than before') {
    super(message);
    this.name = 'SignerChangedError';
  }
}
