const MESSAGES: Record<string, string> = {
  BadUrlError: 'That address is not valid. Use an https address.',
  RepoFetchError: 'The repository could not be reached. Check the address and your connection.',
  RepoIndexError: 'That address did not return a valid repository.',
  RepoExistsError: 'This repository is already added.',
  RepoNotFoundError: 'This repository no longer exists.',
  RepoKeyChangedError: 'The signing key of this repository changed.',
  ReapprovalRequiredError: 'This update asks for more access than before. Review what was added and approve it again.',
  ConsentRequiredError: 'Read and accept the notice first.',
  PackageError: 'The package could not be verified or opened.',
  PackageVerifyError: 'The package could not be verified. Nothing was installed.',
  PackageNotFoundError: 'The repository no longer lists this source. Refresh the repository.',
  PackageHostError: 'The package is served from a host this repository did not declare.',
  DowngradeError: 'This version is older than one that was already installed.',
  AlreadyInstalledError: 'This source is already installed. Check for an update instead.',
  UnsupportedSdkError: 'This source needs a newer version of the app.',
  PlanConsumedError: 'This install was already used. Try again.',
  NotTrustedError: 'This source was revoked. Install it again to approve it.',
  UninstallBlockedError: 'Series in your library still use this source. Remove them first.',
  PkgNotFoundError: 'This source is no longer installed.',
  SourceNotFoundError: 'This source is no longer installed.',
  SourceDisabledError: 'This source is turned off.',
  WrongContentTypeError: 'This source cannot do that.',
  SourceError: 'The source had a problem. Try again later.',
  SourceResultError: 'The source returned something unexpected. Try again later.',
  BodyTooLargeError: 'The download was too large.',
  HttpTimeoutError: 'The request took too long. Try again.',
  BlockedAddressError: 'That address points to a private network and is blocked.',
};

/** Where the code of an error changes the advice. Codes are core's own constants, never source text. */
const BY_CODE: Record<string, Record<string, string>> = {
  PackageVerifyError: {
    HASH_MISMATCH: 'The package does not match what the repository promised. Nothing was installed.',
    BAD_SIGNATURE: 'The package signature is not valid. Nothing was installed.',
    MANIFEST_INVALID: 'The package description is not valid. Nothing was installed.',
    MANIFEST_MISMATCH: 'The package description does not match the repository. Nothing was installed.',
  },
  RepoFetchError: {
    NOT_FOUND: 'No repository was found at that address.',
    HTTP_STATUS: 'The repository answered with an error. Try again later.',
    TOO_MANY_REDIRECTS: 'That address redirected too many times.',
    DOWNGRADE: 'That address redirected to an insecure address.',
  },
};

/** A message core wrote for the user, if the error carries one: plain text, one line, short. Never the error's own text. */
function coreMessage(error: unknown): string | null {
  const m = error instanceof Error ? (error as { userMessage?: unknown }).userMessage : undefined;
  return typeof m === 'string' && m.trim() !== '' && m.length <= 300 && !/[\r\n]/.test(m) ? m.trim() : null;
}

/**
 * A readable message for an error from core. When core supplies a plain-English `userMessage` that is shown;
 * otherwise a message chosen here by the error's name (and code). The error's own text is never shown: it can
 * contain addresses and names that came from a repository or a source. Errors are told apart by name (and code),
 * which also holds for an error that crossed a bridge and lost its class.
 */
export function describeError(error: unknown): string {
  const fromCore = coreMessage(error);
  if (fromCore) return fromCore;
  const name = error instanceof Error ? error.name : '';
  const code = error instanceof Error ? (error as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && BY_CODE[name]?.[code]) return BY_CODE[name][code];
  return MESSAGES[name] ?? 'Something went wrong. Try again.';
}
