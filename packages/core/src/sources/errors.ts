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
  constructor(id: number) {
    super(`no repository with id ${id}`);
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
