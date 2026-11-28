const MESSAGES: Record<string, string> = {
  BadUrlError: 'That address is not valid. Use an https address.',
  RepoFetchError: 'The repository could not be reached. Check the address and your connection.',
  RepoIndexError: 'That address did not return a valid repository.',
  RepoExistsError: 'This repository is already added.',
  RepoKeyChangedError: 'The signing key of this repository changed.',
  PackageError: 'The package could not be verified or opened.',
  PackageHostError: 'The package is served from a host this repository did not declare.',
  DowngradeError: 'This version is older than one that was already installed.',
  UnsupportedSdkError: 'This source needs a newer version of the app.',
  UnsupportedContentTypeError: 'This kind of source is not supported yet.',
  PlanConsumedError: 'This install was already used. Try again.',
  BodyTooLargeError: 'The download was too large.',
  HttpTimeoutError: 'The request took too long. Try again.',
  BlockedAddressError: 'That address points to a private network and is blocked.',
};

/**
 * A readable message for an error from core. The error's own text is never shown: it can contain
 * addresses and names that came from a repository or a source.
 */
export function describeError(error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  return MESSAGES[name] ?? 'Something went wrong. Try again.';
}
