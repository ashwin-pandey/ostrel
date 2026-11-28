import { BlockedAddressError, BodyTooLargeError, type HttpResponse, type HttpUrl, type Ports } from '../ports';
import { RepoFetchError } from '../sources/errors';
import { resolveUrl } from './url';

export const MAX_REDIRECTS = 5;
export const MAX_REPO_BODY_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 30_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

function headerValue(res: HttpResponse, name: string): string | undefined {
  const key = Object.keys(res.headers).find((k) => k.toLowerCase() === name);
  return key === undefined ? undefined : res.headers[key]?.[0];
}

/**
 * GET with manual redirect handling for repository resources (index, package, refresh). Every `Location` is
 * re-parsed strictly; a hop to http is refused. Repository hosts are not source domains, so no allowlist applies
 * here; the HttpPort adapter's private-address block still does.
 */
export async function fetchRepoResource(
  ports: Ports,
  url: HttpUrl,
  opts: { maxRedirects?: number; maxBytes?: number; accept?: string; signal?: AbortSignal; /** Called with every redirect target before it is requested; throw to refuse the hop. */ checkHop?: (next: HttpUrl) => void } = {},
): Promise<{ finalUrl: HttpUrl; status: number; body: Uint8Array }> {
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  const maxBytes = opts.maxBytes ?? MAX_REPO_BODY_BYTES;
  let current = url;
  for (let hops = 0; ; hops++) {
    let res: HttpResponse;
    try {
      res = await ports.http.request(
        { url: current, method: 'GET', headers: opts.accept ? { accept: opts.accept } : {}, timeoutMs: FETCH_TIMEOUT_MS },
        opts.signal ? { signal: opts.signal } : undefined,
      );
    } catch (e) {
      if (e instanceof BodyTooLargeError || e instanceof BlockedAddressError) throw e;
      throw new RepoFetchError('NETWORK', e instanceof Error ? e.message : 'request failed');
    }
    if (res.body.length > maxBytes) throw new BodyTooLargeError();

    if (REDIRECT_STATUSES.has(res.status)) {
      if (hops >= maxRedirects) throw new RepoFetchError('TOO_MANY_REDIRECTS', `more than ${maxRedirects} redirects`);
      const location = headerValue(res, 'location');
      if (!location) throw new RepoFetchError('HTTP_STATUS', `redirect (${res.status}) without a Location header`);
      if (/^http:/i.test(location.trim())) throw new RepoFetchError('DOWNGRADE', 'redirect to an unencrypted address');
      try {
        current = resolveUrl(current, location);
      } catch {
        throw new RepoFetchError('HTTP_STATUS', 'redirect to an invalid address');
      }
      opts.checkHop?.(current);
      continue;
    }
    if (res.status === 404 || res.status === 410) throw new RepoFetchError('NOT_FOUND', `not found (${res.status})`);
    if (res.status < 200 || res.status >= 300) throw new RepoFetchError('HTTP_STATUS', `unexpected status ${res.status}`);
    return { finalUrl: current, status: res.status, body: res.body };
  }
}
