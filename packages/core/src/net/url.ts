// Strict URL handling for repository and package addresses. Deliberately NOT the WHATWG parser for anything but IDN
// conversion: the rules are small, explicit and mirrored by the Swift tests through shared/fixtures/url-differential.json.
import { DOMAIN_RE } from '@ostrel/shared';
import type { HttpUrl } from '../ports';
import { BadUrlError } from '../sources/errors';

// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE = /[\u0000- \u007f-\u009f]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

function bad(why: string): never {
  throw new BadUrlError(`not a valid https address: ${why}`);
}

function normalizeHost(raw: string): string {
  let host = raw.toLowerCase();
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (host === '') bad('empty host');
  if (host.includes('*')) bad('wildcard host');
  // eslint-disable-next-line no-control-regex
  if (/[^\u0000-\u007f]/.test(host)) {
    try {
      host = new URL(`https://${host}/`).hostname;
    } catch {
      bad('invalid host');
    }
  }
  if (!DOMAIN_RE.test(host)) bad('host is not a domain name');
  return host;
}

/** Parses an absolute https URL. Throws {@link BadUrlError}. */
export function parseStrictUrl(input: string): HttpUrl {
  const text = input.trim();
  if (CONTROL.test(text)) bad('control character');
  if (text.includes('\\')) bad('backslash');
  const m = /^https:\/\/([^/?#]*)([^#]*)/i.exec(text);
  if (!m) bad('not an https address');
  const authority = m[1] as string;
  let rest = m[2] as string;
  if (authority.includes('@')) bad('credentials in address');
  if (authority.startsWith('[')) bad('IP literal');
  let hostPart = authority;
  const colon = authority.lastIndexOf(':');
  if (colon !== -1) {
    hostPart = authority.slice(0, colon);
    const port = authority.slice(colon + 1);
    if (!/^\d+$/.test(port) || Number(port) !== 443) bad('only port 443 is allowed');
  }
  const host = normalizeHost(hostPart);
  if (rest === '') rest = '/';
  else if (rest.startsWith('?')) rest = `/${rest}`;
  if (/\s/.test(rest)) bad('whitespace in path');
  return { scheme: 'https', host, port: 443, pathAndQuery: rest };
}

/** The canonical string form (default port omitted, fragment gone). */
export function formatUrl(u: HttpUrl): string {
  return `https://${u.host}${u.pathAndQuery}`;
}

function removeDotSegments(path: string): string {
  const out: string[] = [];
  const segments = path.split('/');
  segments.forEach((seg, i) => {
    const last = i === segments.length - 1;
    if (seg === '.') {
      if (last) out.push('');
    } else if (seg === '..') {
      if (out.length > 1) out.pop();
      if (last) out.push('');
    } else {
      out.push(seg);
    }
  });
  const joined = out.join('/');
  return joined.startsWith('/') ? joined : `/${joined}`;
}

/** Resolves a reference (as found in an index or a Location header) against `base`, with the same strict rules. */
export function resolveUrl(base: HttpUrl, ref: string): HttpUrl {
  const r = ref.trim();
  if (r === '') bad('empty reference');
  if (CONTROL_OR_SPACE.test(r) || r.includes('\\')) bad('control character, space or backslash in reference');
  if (/^[a-z][a-z0-9+.-]*:/i.test(r)) return parseStrictUrl(r);
  if (r.startsWith('//')) bad('protocol-relative reference');
  const noFragment = r.split('#')[0] as string;
  if (noFragment === '') bad('empty reference');
  const basePath = base.pathAndQuery.split('?', 1)[0] ?? '/';
  let target: string;
  if (noFragment.startsWith('/')) target = noFragment;
  else if (noFragment.startsWith('?')) target = `${basePath}${noFragment}`;
  else target = `${basePath.slice(0, basePath.lastIndexOf('/') + 1)}${noFragment}`;
  const q = target.indexOf('?');
  const path = removeDotSegments(q === -1 ? target : target.slice(0, q));
  const query = q === -1 ? '' : target.slice(q);
  return parseStrictUrl(`https://${base.host}${path}${query}`);
}

/** Exact match, or `*.x` matching one or more labels below `x` (never `x` itself). Both sides are expected lowercase. */
export function hostMatches(host: string, domains: readonly string[]): boolean {
  return domains.some((d) => {
    if (d.startsWith('*.')) {
      const suffix = d.slice(1); // ".x"
      return host.length > suffix.length && host.endsWith(suffix);
    }
    return host === d;
  });
}
