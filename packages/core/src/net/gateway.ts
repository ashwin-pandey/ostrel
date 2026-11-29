import type { Permission } from '@ostrel/shared';
import type { HttpResponse, HttpUrl, Ports } from '../ports';
import type { CallBudget } from './budget';
import { createCookieJar } from './cookie-jar';
import { GatewayError } from './errors';
import { CROSS_HOST_REDIRECT_HEADERS, DEFAULT_REQUEST_TIMEOUT_MS, DENIED_REQUEST_HEADER_PREFIXES, DENIED_REQUEST_HEADERS, MAX_GATEWAY_REDIRECTS, MAX_REQUEST_TIMEOUT_MS, RATE } from './limits';
import { hostMatches, parseStrictUrl, resolveUrl } from './url';

export { GatewayError };

export type GatewayRequest = {
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: Uint8Array;
  /** Trusted core callers only (the image loader); the host API never forwards it. */
  saveTo?: string;
  timeoutMs?: number;
};

export type GatewayContext = { domains: string[]; permissions: Permission[]; budget: CallBudget; signal?: AbortSignal };

export interface Gateway {
  request(sourceId: number, req: GatewayRequest, ctx: GatewayContext): Promise<HttpResponse & { finalUrl: HttpUrl }>;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const aborted = () => new GatewayError('ABORTED', 'the call was aborted');

function sanitizeHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rawName, value] of Object.entries(input ?? {})) {
    const name = rawName.toLowerCase();
    if (typeof value !== 'string' || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || /[\r\n\0]/.test(value)) continue;
    if (DENIED_REQUEST_HEADERS.includes(name) || DENIED_REQUEST_HEADER_PREFIXES.some((p) => name.startsWith(p))) continue;
    out[name] = value;
  }
  return out;
}

function headerValues(headers: Record<string, string[]>, name: string): string[] {
  return Object.entries(headers)
    .filter(([k]) => k.toLowerCase() === name)
    .flatMap(([, v]) => v);
}

/**
 * The only way a source reaches the network. Core-side checks (permission, domains on every hop, redirects, headers,
 * cookies, budgets, rate); the HttpPort adapter adds the private-address block.
 */
export type GatewayOptions = {
  /** Per-source request rate; defaults to `RATE`. Only trusted core callers (the image loader) set it; sources always get `RATE`. */
  rate?: { requests: number; perMs: number };
};

export function createGateway(ports: Ports, options: GatewayOptions = {}): Gateway {
  const { clock } = ports;
  const rate = options.rate ?? RATE;
  const startedAt = new Map<number, number[]>();

  /** At most rate.requests start per source in any rate.perMs period; others wait. Times in the future (clock moved back) are forgotten. */
  async function rateLimit(sourceId: number, signal: AbortSignal | undefined): Promise<void> {
    for (;;) {
      const now = clock.now().getTime();
      const times = (startedAt.get(sourceId) ?? []).filter((t) => t > now - rate.perMs && t <= now);
      if (times.length < rate.requests) {
        times.push(now);
        startedAt.set(sourceId, times);
        return;
      }
      startedAt.set(sourceId, times);
      try {
        await clock.sleep(Math.max(1, (times[0] as number) + rate.perMs - now), signal);
      } catch {
        throw aborted();
      }
    }
  }

  return {
    async request(sourceId, req, ctx) {
      if (ctx.signal?.aborted) throw aborted();
      if (!ctx.permissions.includes('net')) throw new GatewayError('PERMISSION', 'this source does not have the net permission');
      let url: HttpUrl;
      try {
        url = parseStrictUrl(req.url);
      } catch {
        throw new GatewayError('BAD_URL', 'the address is not a valid https address');
      }
      if (!hostMatches(url.host, ctx.domains)) throw new GatewayError('DOMAIN', `${url.host} is not one of this source's domains`);

      let method: 'GET' | 'POST' | 'HEAD' = req.method ?? 'GET';
      let body = method === 'POST' ? req.body : undefined;
      const headers = sanitizeHeaders(req.headers);
      const jar = ctx.permissions.includes('cookies') ? createCookieJar(ports, sourceId, ctx.domains) : null;
      const timeoutMs = req.timeoutMs && req.timeoutMs > 0 ? Math.min(req.timeoutMs, MAX_REQUEST_TIMEOUT_MS) : DEFAULT_REQUEST_TIMEOUT_MS;

      for (let hop = 0; ; hop++) {
        if (ctx.signal?.aborted) throw aborted();
        ctx.budget.chargeRequest();
        await rateLimit(sourceId, ctx.signal);

        const sent = { ...headers };
        if (jar) {
          const cookie = await jar.cookieHeaderFor(url, 'https');
          if (cookie) sent['cookie'] = cookie;
        }
        let res: HttpResponse;
        try {
          res = await ports.http.request(
            { url, method, headers: sent, ...(body ? { body } : {}), timeoutMs, ...(req.saveTo ? { saveTo: req.saveTo } : {}) },
            ctx.signal ? { signal: ctx.signal } : undefined,
          );
        } catch (e) {
          if (ctx.signal?.aborted) throw aborted();
          throw e;
        }
        ctx.budget.chargeBytes(res.body.length);
        if (jar) {
          const setCookie = headerValues(res.headers, 'set-cookie');
          if (setCookie.length > 0) await jar.store(url, setCookie);
        }

        const location = REDIRECT_STATUSES.has(res.status) ? headerValues(res.headers, 'location')[0] : undefined;
        if (!location) return { ...res, finalUrl: url };

        if (hop >= MAX_GATEWAY_REDIRECTS) throw new GatewayError('REDIRECTS', `more than ${MAX_GATEWAY_REDIRECTS} redirects`);
        if (/^http:/i.test(location.trim())) throw new GatewayError('DOWNGRADE', 'redirect to an unencrypted address');
        let next: HttpUrl;
        try {
          next = resolveUrl(url, location);
        } catch {
          throw new GatewayError('BAD_URL', 'redirect to an invalid address');
        }
        if (!hostMatches(next.host, ctx.domains)) throw new GatewayError('DOMAIN', `redirect to ${next.host}, which is not one of this source's domains`);

        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
          method = method === 'HEAD' ? 'HEAD' : 'GET';
          body = undefined;
        }
        if (next.host !== url.host) {
          // A header the source set for one host must not follow a redirect to another (S1-13); the jar rebuilds Cookie per host.
          for (const name of Object.keys(headers)) if (!CROSS_HOST_REDIRECT_HEADERS.includes(name)) delete headers[name];
        }
        url = next;
      }
    },
  };
}
