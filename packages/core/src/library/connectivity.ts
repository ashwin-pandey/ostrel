import { SandboxError, SandboxMemory, SandboxTimeout } from '@ostrel/source-runtime';
import { ImageError } from '../images/errors';
import { GatewayError } from '../net/errors';
import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError } from '../ports';
import { RepoFetchError, RepoKeyChangedError, SOURCE_REFUSAL_CODES, SourceDisabledError, SourceError, SourceResultError, WrongContentTypeError } from '../sources/errors';

export type ErrorClass = 'offline' | 'timeout' | 'blocked' | 'source' | 'unknown';

const NETWORK_CODES = new Set(['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'EAI_AGAIN', 'EPIPE']);
const NETWORK_MESSAGE = /failed to fetch|network request failed|internet connection appears to be offline|network connection was lost|not connected to the internet/i;
const BLOCKING_GATEWAY_CODES = new Set(['BAD_URL', 'PERMISSION', 'DOMAIN', 'REDIRECTS', 'DOWNGRADE', 'BLOCKED_STRICT']);

function classifyOne(e: unknown): ErrorClass | null {
  if (e instanceof HttpTimeoutError || e instanceof SandboxTimeout) return 'timeout';
  if (e instanceof BlockedAddressError || e instanceof RepoKeyChangedError) return 'blocked';
  if (e instanceof GatewayError) return BLOCKING_GATEWAY_CODES.has(e.code) ? 'blocked' : e.code === 'ABORTED' ? null : 'source';
  if (e instanceof RepoFetchError) return e.code === 'NETWORK' ? 'offline' : null;
  if (e instanceof SourceError && SOURCE_REFUSAL_CODES.has(e.code)) return 'blocked'; // the app refused a request of an Android extension
  if (e instanceof SourceResultError || e instanceof SourceError || e instanceof SandboxMemory || e instanceof SandboxError) return 'source';
  if (e instanceof SourceDisabledError || e instanceof WrongContentTypeError || e instanceof BodyTooLargeError || e instanceof ImageError) return 'source';
  if (typeof e === 'object' && e !== null) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string' && NETWORK_CODES.has(code)) return 'offline';
    if (e instanceof Error && NETWORK_MESSAGE.test(e.message)) return 'offline';
  }
  return null;
}

/**
 * Sorts a failure into the class the UI shows: no connection, too slow, refused by the app's own rules, the source
 * misbehaving, or unknown. Looks through `cause` (a few levels deep) because services wrap errors; a specific cause
 * wins over a generic `source` wrapper.
 */
export function classifyError(e: unknown): ErrorClass {
  let fallback: ErrorClass = 'unknown';
  let current: unknown = e;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth++) {
    const hit = classifyOne(current);
    if (hit && hit !== 'source') return hit;
    if (hit) fallback = hit;
    current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined;
  }
  return fallback;
}
