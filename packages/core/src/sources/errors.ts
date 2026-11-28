// Typed errors of the source services. Every error has a stable `code` so UI and tests never match on messages.

export class BadUrlError extends Error {
  readonly code = 'BAD_URL';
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

export class RepoFetchError extends Error {
  readonly code: RepoFetchCode;
  constructor(code: RepoFetchCode, message: string) {
    super(message);
    this.name = 'RepoFetchError';
    this.code = code;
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

export type PackageVerifyCode = 'HASH_MISMATCH' | 'BAD_SIGNATURE' | 'MANIFEST_INVALID' | 'MANIFEST_MISMATCH';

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
