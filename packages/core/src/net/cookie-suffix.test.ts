import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { createFakePorts } from '../testing/fakes';
import { createCookieJar } from './cookie-jar';
import { registrableDomain } from './registrable';
import type { HttpUrl } from '../ports';

const url = (host: string): HttpUrl => ({ scheme: 'https', host, port: 443, pathAndQuery: '/' });

async function jar() {
  const ports = createFakePorts();
  await createCore(ports);
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,backend) VALUES (1,'p',1,15,'x','safe','[]','[]','k','jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'a','S','en')");
  return createCookieJar(ports, 1, [], { anyDomain: true });
}

describe('registrableDomain', () => {
  it('last two labels, three under co.uk-shaped endings', () => {
    expect(registrableDomain('www.site.example.invalid')).toBe('example.invalid');
    expect(registrableDomain('a.b.example.co.uk')).toBe('example.co.uk');
    expect(registrableDomain('example.com.au')).toBe('example.com.au');
    expect(registrableDomain('localhost')).toBe('localhost');
  });
});

describe('a cookie of the public policy may not be scoped to a public suffix (security review)', () => {
  it('Domain=co.uk from a co.uk site is refused, so it cannot reach unrelated co.uk hosts the extension contacts', async () => {
    const j = await jar();
    await j.store(url('shop.evil.co.uk'), ['t=1; Domain=co.uk; Path=/', 'ok=2; Domain=evil.co.uk; Path=/']);
    expect(await j.cookieHeaderFor(url('img.evil.co.uk'), 'https')).toBe('ok=2');
    expect(await j.cookieHeaderFor(url('other.example.co.uk'), 'https')).toBeNull();
  });

  it('the same for WebView cookies', async () => {
    const j = await jar();
    await j.storeFromWebView(url('shop.evil.co.uk'), [
      { name: 't', value: '1', domain: '.co.uk', path: '/', secure: true, expires: null },
      { name: 'ok', value: '2', domain: '.evil.co.uk', path: '/', secure: true, expires: null },
    ]);
    expect(await j.cookieHeaderFor(url('other.example.co.uk'), 'https')).toBeNull();
    expect(await j.cookieHeaderFor(url('shop.evil.co.uk'), 'https')).toBe('ok=2');
  });

  it('ordinary domains are unchanged', async () => {
    const j = await jar();
    await j.store(url('www.example.invalid'), ['cf=1; Domain=example.invalid; Path=/']);
    expect(await j.cookieHeaderFor(url('api.example.invalid'), 'https')).toBe('cf=1');
  });
});
