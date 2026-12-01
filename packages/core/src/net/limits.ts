// Every limit and deny-list of the source network boundary lives in this one file, so a security review reads them
// in one place. Changing a value here changes behaviour for every source.

/** Request headers a source may never set: the gateway or the adapter owns them. `proxy-*` is matched by prefix. */
export const DENIED_REQUEST_HEADERS: readonly string[] = ['host', 'cookie', 'content-length', 'connection', 'transfer-encoding', 'upgrade'];
/**
 * The only source-supplied headers that follow a redirect to another host (security review S1-13). Everything else
 * (authorization, api keys, custom tokens, referer) is dropped for the rest of the call; the cookie jar rebuilds
 * `cookie` for each host itself.
 */
export const CROSS_HOST_REDIRECT_HEADERS: readonly string[] = ['accept', 'accept-language', 'content-type', 'user-agent'];
export const DENIED_REQUEST_HEADER_PREFIXES: readonly string[] = ['proxy-'];

/** Redirect hops followed per request, each re-checked against the source's domains. */
export const MAX_GATEWAY_REDIRECTS = 5;

/** Per source, across calls: at most `requests` requests start in any `perMs` period; further ones wait. */
export const RATE = { requests: 2, perMs: 1000 } as const;

/** Per source call. */
export const DEFAULT_BUDGET = { requests: 40, bytes: 50 * 1024 * 1024 } as const;
/**
 * What one call into an Android extension may use. Such an extension often loads a chapter list one small page at a time, so
 * a long series needs far more than the 40 requests made for the lightweight JavaScript sources. Still finite: a runaway call is cut off.
 */
export const JVM_BUDGET = { requests: 400, bytes: 100 * 1024 * 1024 } as const;

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const MAX_REQUEST_TIMEOUT_MS = 45_000;

/** Cookie jar limits (per source). Extras are dropped, never evicting what is already stored. */
export const MAX_COOKIES_PER_SOURCE = 50;
export const MAX_COOKIE_BYTES = 4096;
export const COOKIE_JAR_KEY_NAME = 'cookie-jar-key';
