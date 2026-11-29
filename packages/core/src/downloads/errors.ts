import { ImageError } from '../images/errors';
import { classifyError } from '../library/connectivity';
import { NoPagesError } from '../library/errors';
import { GatewayError } from '../net/errors';
import { RepoKeyChangedError, SourceDisabledError } from '../sources/errors';
import { badPageReason, REASON } from './reasons';

/** A page the source sent that is not an image (or is too big). `index` counts from 1. */
export class BadPageError extends Error {
  readonly index: number;
  constructor(index: number) {
    super(`page ${index} is not a usable image`);
    this.name = 'BadPageError';
    this.index = index;
  }
}

/** A failure whose plain reason (see reasons.ts) is already decided; `cause` keeps the technical detail for the log. */
export class DownloadFailure extends Error {
  readonly retryable: boolean;
  readonly reason: string;
  constructor(reason: string, retryable = false, cause?: unknown) {
    super(reason, cause === undefined ? undefined : { cause });
    this.name = 'DownloadFailure';
    this.reason = reason;
    this.retryable = retryable;
  }
}

export type Failure = { retryable: boolean; text: string };

/**
 * Retryable: timeouts, network errors, HTTP 5xx and 429. Not retryable: the gateway refusing the request, a 4xx other
 * than 429, a non-image or oversize page, a disabled source. `text` is one of the fixed reasons in reasons.ts: it is
 * stored in `download.error` and shown to the person, so it never contains what the source or the network said.
 */
export function classifyFailure(e: unknown): Failure {
  if (e instanceof DownloadFailure) return { retryable: e.retryable, text: e.reason };
  if (e instanceof BadPageError) return { retryable: false, text: badPageReason(e.index) };
  if (e instanceof NoPagesError) return { retryable: false, text: REASON.NO_PAGES };
  if (e instanceof SourceDisabledError || e instanceof RepoKeyChangedError) return { retryable: false, text: REASON.SOURCE_DISABLED };
  if (e instanceof ImageError) {
    if (e.code !== 'BAD_STATUS') return { retryable: false, text: REASON.BAD_IMAGE };
    const status = e.status ?? 0;
    if (status === 429 || status >= 500) return { retryable: true, text: REASON.BUSY };
    return { retryable: false, text: status === 404 ? REASON.NOT_FOUND : REASON.REFUSED };
  }
  if (e instanceof GatewayError) return { retryable: false, text: REASON.BLOCKED };
  switch (classifyError(e)) {
    case 'timeout':
      return { retryable: true, text: REASON.TIMEOUT };
    case 'offline':
      return { retryable: true, text: REASON.OFFLINE };
    case 'blocked':
      return { retryable: false, text: REASON.BLOCKED };
    case 'source':
      return { retryable: false, text: REASON.SOURCE_ERROR };
    default:
      return { retryable: true, text: REASON.UNKNOWN };
  }
}
