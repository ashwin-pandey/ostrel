import { ImageError } from '../images/errors';
import { classifyError } from '../library/connectivity';
import { NoPagesError } from '../library/errors';
import { GatewayError } from '../net/errors';
import { RepoKeyChangedError, SourceDisabledError } from '../sources/errors';

/** A page the source sent that is not an image (or is too big). `index` counts from 1. */
export class BadPageError extends Error {
  readonly index: number;
  constructor(index: number) {
    super(`page ${index} is not a usable image`);
    this.name = 'BadPageError';
    this.index = index;
  }
}

/** A failure with its human text already decided. */
export class DownloadFailure extends Error {
  readonly retryable: boolean;
  constructor(text: string, retryable = false, cause?: unknown) {
    super(text, cause === undefined ? undefined : { cause });
    this.name = 'DownloadFailure';
    this.retryable = retryable;
  }
}

export type Failure = { retryable: boolean; text: string };

const GATEWAY_TEXT: Record<string, string> = {
  DOMAIN: 'domain not allowed',
  PERMISSION: 'not allowed',
  BAD_URL: 'bad address',
  DOWNGRADE: 'insecure redirect',
  REDIRECTS: 'too many redirects',
};

/**
 * Retryable: timeouts, network errors, HTTP 5xx and 429. Not retryable: the gateway refusing the request, a 4xx other
 * than 429, a non-image or oversize page, a disabled source. `text` is the short string stored in `download.error`.
 */
export function classifyFailure(e: unknown): Failure {
  if (e instanceof DownloadFailure) return { retryable: e.retryable, text: e.message };
  if (e instanceof BadPageError) return { retryable: false, text: `bad page ${e.index}` };
  if (e instanceof NoPagesError) return { retryable: false, text: 'no pages' };
  if (e instanceof SourceDisabledError || e instanceof RepoKeyChangedError) return { retryable: false, text: 'source disabled' };
  if (e instanceof ImageError) {
    if (e.code !== 'BAD_STATUS') return { retryable: false, text: 'bad image' };
    const status = e.status ?? 0;
    if (status === 429) return { retryable: true, text: 'server busy' };
    if (status >= 500) return { retryable: true, text: 'server error' };
    return { retryable: false, text: status === 404 ? 'page not found' : `http ${status}` };
  }
  if (e instanceof GatewayError) return { retryable: false, text: GATEWAY_TEXT[e.code] ?? 'blocked' };
  switch (classifyError(e)) {
    case 'timeout':
      return { retryable: true, text: 'timeout' };
    case 'offline':
      return { retryable: true, text: 'offline' };
    case 'blocked':
      return { retryable: false, text: 'blocked' };
    case 'source':
      return { retryable: false, text: 'source error' };
    default:
      return { retryable: true, text: 'network error' };
  }
}
