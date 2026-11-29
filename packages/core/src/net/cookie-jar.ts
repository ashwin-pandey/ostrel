import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { randomBytes } from '@noble/ciphers/utils.js';
import { base64ToBytes, bytesToBase64 } from '@ostrel/shared';
import type { HttpUrl, Ports } from '../ports';
import { COOKIE_JAR_KEY_NAME, MAX_COOKIE_BYTES, MAX_COOKIES_PER_SOURCE } from './limits';
import { registrableDomain } from './registrable';
import { hostMatches } from './url';

export { MAX_COOKIE_BYTES, MAX_COOKIES_PER_SOURCE };

/** A cookie handed over by the extension WebView after the user solved a challenge. */
export type ImportedCookie = { name: string; value: string; domain: string; path: string; secure: boolean; expires: number | null };

export interface CookieJar {
  cookieHeaderFor(url: HttpUrl, scheme: 'https' | 'http'): Promise<string | null>;
  store(url: HttpUrl, setCookie: string[]): Promise<void>;
  /** Stores WebView cookies for `url` under the same rules as `Set-Cookie` (domain must cover the page, size and count caps). */
  storeFromWebView(url: HttpUrl, cookies: readonly ImportedCookie[]): Promise<void>;
  clear(): Promise<void>;
}

type Cookie = { name: string; value: string; domain: string; hostOnly: boolean; path: string; expires: number | null; secure: boolean };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const NONCE_BYTES = 24;

const domainMatches = (host: string, cookie: Cookie) => (cookie.hostOnly ? host === cookie.domain : host === cookie.domain || host.endsWith(`.${cookie.domain}`));

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || requestPath.charAt(cookiePath.length) === '/';
}

function defaultPath(pathAndQuery: string): string {
  const path = pathAndQuery.split('?', 1)[0] ?? '/';
  if (!path.startsWith('/') || path.lastIndexOf('/') === 0) return '/';
  return path.slice(0, path.lastIndexOf('/'));
}

/** A `Domain` attribute is acceptable when it is a suffix of the request host with two or more labels and the source may talk to it. */
function domainAllowed(domain: string, host: string, sourceDomains: readonly string[], anyDomain = false): boolean {
  if (!domain.includes('.')) return false;
  if (host !== domain && !host.endsWith(`.${domain}`)) return false;
  // The public policy has no domain list: the page's own host is the limit, and the cookie may not reach above its registrable
  // domain (`Domain=co.uk` would be sent to every unrelated .co.uk host the extension talks to).
  if (anyDomain) return domain.split('.').length >= registrableDomain(host).split('.').length;
  return hostMatches(domain, sourceDomains) || sourceDomains.some((d) => d.startsWith('*.') && d.slice(2) === domain);
}

export function createCookieJar(ports: Ports, sourceId: number, sourceDomains: readonly string[], opts: { anyDomain?: boolean } = {}): CookieJar {
  const { db, secrets, clock } = ports;

  async function key(create: boolean): Promise<Uint8Array | null> {
    const stored = await secrets.get(COOKIE_JAR_KEY_NAME);
    if (stored) {
      try {
        const k = base64ToBytes(stored);
        if (k.length === 32) return k;
      } catch {
        /* fall through to a new key */
      }
    }
    if (!create) return null;
    const fresh = randomBytes(32);
    await secrets.set(COOKIE_JAR_KEY_NAME, bytesToBase64(fresh));
    return fresh;
  }

  async function load(): Promise<Cookie[]> {
    const row = (await db.query<{ blob: string }>('SELECT blob FROM source_cookie_jar WHERE source_id = ?', [sourceId]))[0];
    if (!row) return [];
    try {
      const k = await key(false);
      if (!k) return [];
      const raw = base64ToBytes(row.blob);
      const plain = xchacha20poly1305(k, raw.slice(0, NONCE_BYTES)).decrypt(raw.slice(NONCE_BYTES));
      const parsed: unknown = JSON.parse(decoder.decode(plain));
      return Array.isArray(parsed) ? (parsed as Cookie[]) : [];
    } catch {
      return []; // wrong key or damaged data: an empty jar, never an error
    }
  }

  async function save(cookies: Cookie[]): Promise<void> {
    const k = (await key(true)) as Uint8Array;
    const nonce = randomBytes(NONCE_BYTES);
    const sealed = xchacha20poly1305(k, nonce).encrypt(encoder.encode(JSON.stringify(cookies)));
    const blob = new Uint8Array(NONCE_BYTES + sealed.length);
    blob.set(nonce);
    blob.set(sealed, NONCE_BYTES);
    await db.exec(
      'INSERT INTO source_cookie_jar(source_id, blob, updated_at) VALUES (?, ?, ?) ON CONFLICT(source_id) DO UPDATE SET blob = excluded.blob, updated_at = excluded.updated_at',
      [sourceId, bytesToBase64(blob), clock.now().getTime()],
    );
  }

  function parse(url: HttpUrl, header: string, now: number): { cookie: Cookie; remove: boolean } | null {
    const parts = header.split(';');
    const pair = (parts.shift() ?? '').trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) return null;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (name === '' || encoder.encode(name + value).length > MAX_COOKIE_BYTES) return null;

    let domain = url.host;
    let hostOnly = true;
    let path = defaultPath(url.pathAndQuery);
    let expires: number | null = null;
    let maxAge: number | null = null;
    let secure = false;
    for (const part of parts) {
      const i = part.indexOf('=');
      const attr = (i === -1 ? part : part.slice(0, i)).trim().toLowerCase();
      const val = i === -1 ? '' : part.slice(i + 1).trim();
      if (attr === 'domain') {
        const d = val.replace(/^\./, '').toLowerCase();
        if (!domainAllowed(d, url.host, sourceDomains, opts.anyDomain === true)) return null;
        domain = d;
        hostOnly = false;
      } else if (attr === 'path') {
        if (val.startsWith('/')) path = val;
      } else if (attr === 'max-age') {
        if (/^-?\d+$/.test(val)) maxAge = Number(val);
      } else if (attr === 'expires') {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) expires = t;
      } else if (attr === 'secure') {
        secure = true;
      } // SameSite, HttpOnly and unknown attributes are parsed and ignored
    }
    if (maxAge !== null) expires = maxAge <= 0 ? 0 : now + maxAge * 1000; // Max-Age wins over Expires
    return { cookie: { name, value, domain, hostOnly, path, expires, secure }, remove: expires !== null && expires <= now };
  }

  const jar: CookieJar = {
    async cookieHeaderFor(url, scheme) {
      const now = clock.now().getTime();
      const usable = (await load())
        .filter((c) => (c.expires === null || c.expires > now) && domainMatches(url.host, c) && pathMatches(url.pathAndQuery.split('?', 1)[0] ?? '/', c.path) && (!c.secure || scheme === 'https'))
        .map((c, order) => ({ c, order }))
        .sort((a, b) => b.c.path.length - a.c.path.length || a.order - b.order);
      return usable.length === 0 ? null : usable.map(({ c }) => `${c.name}=${c.value}`).join('; ');
    },

    async store(url, setCookie) {
      const now = clock.now().getTime();
      let cookies = (await load()).filter((c) => c.expires === null || c.expires > now);
      let changed = false;
      for (const header of setCookie) {
        const parsed = parse(url, header, now);
        if (!parsed) continue;
        const { cookie, remove } = parsed;
        const same = (c: Cookie) => c.name === cookie.name && c.domain === cookie.domain && c.path === cookie.path && c.hostOnly === cookie.hostOnly;
        const index = cookies.findIndex(same);
        if (remove) {
          if (index !== -1) {
            cookies = cookies.filter((c) => !same(c));
            changed = true;
          }
        } else if (index !== -1) {
          cookies[index] = cookie;
          changed = true;
        } else if (cookies.length < MAX_COOKIES_PER_SOURCE) {
          cookies.push(cookie);
          changed = true;
        }
      }
      if (changed) await save(cookies);
    },

    async storeFromWebView(url, cookies) {
      const now = clock.now().getTime();
      const headers: string[] = [];
      for (const c of cookies) {
        // Everything goes through the Set-Cookie parser, so nothing may carry a character that would end its attribute.
        const plain = (v: string) => !/[;\r\n\0]/.test(v);
        if (!plain(c.name) || !plain(c.value) || !plain(c.domain) || !plain(c.path) || c.name === '' || c.name.includes('=')) continue;
        if (c.secure && url.scheme !== 'https') continue;
        if (c.expires !== null && c.expires <= now) continue;
        const domain = c.domain.replace(/^\./, '').toLowerCase();
        let header = `${c.name}=${c.value}`;
        if (domain !== '' && domain !== url.host) header += `; Domain=${domain}`;
        if (c.path.startsWith('/')) header += `; Path=${c.path}`;
        if (c.expires !== null) header += `; Max-Age=${Math.max(1, Math.floor((c.expires - now) / 1000))}`;
        if (c.secure) header += '; Secure';
        headers.push(header);
      }
      if (headers.length > 0) await jar.store(url, headers);
    },

    async clear() {
      await db.exec('DELETE FROM source_cookie_jar WHERE source_id = ?', [sourceId]);
    },
  };
  return jar;
}
