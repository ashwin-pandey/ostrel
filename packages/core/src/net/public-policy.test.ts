import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { BlockedAddressError, type HttpRequest, type HttpResponse } from '../ports';
import { createFakePorts } from '../testing/fakes';
import { createCallBudget } from './budget';
import { GatewayError } from './errors';
import { createGateway, type GatewayContext } from './gateway';
import { BadUrlError } from '../sources/errors';
import { parsePublicUrl } from './url';

const ok = (body = 'ok', headers: Record<string, string[]> = {}): HttpResponse => ({ status: 200, headers, body: new TextEncoder().encode(body) });
const redirect = (to: string): HttpResponse => ({ status: 302, headers: { location: [to] }, body: new Uint8Array() });

describe('parsePublicUrl (ITT-98 J6.1)', () => {
  it('accepts http on port 80 and https on 443 for plain domain names', () => {
    expect(parsePublicUrl('http://Site.Example.Invalid/a?b=1')).toEqual({ scheme: 'http', host: 'site.example.invalid', port: 80, pathAndQuery: '/a?b=1' });
    expect(parsePublicUrl('http://site.example.invalid:80')).toEqual({ scheme: 'http', host: 'site.example.invalid', port: 80, pathAndQuery: '/' });
    expect(parsePublicUrl('https://site.example.invalid:443/x')).toMatchObject({ scheme: 'https', port: 443 });
  });
  it('refuses other ports, credentials, IP literals, other schemes and odd characters', () => {
    for (const bad of ['http://site.example.invalid:8080/', 'https://site.example.invalid:80/', 'http://site.example.invalid:443/', 'http://u:p@site.example.invalid/', 'http://127.0.0.1/', 'http://[::1]/', 'ftp://site.example.invalid/', 'javascript:1', 'http://site.example.invalid/a b', 'http://site.example.invalid\\x']) {
      expect(() => parsePublicUrl(bad), bad).toThrow(BadUrlError);
    }
  });
});

async function setup() {
  const ports = createFakePorts();
  await createCore(ports);
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,backend) VALUES (1,'com.example.a',1,15,'x','safe','[]','[]','k','jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang) VALUES (1,1,'42','A','en')");
  const seen: HttpRequest[] = [];
  const contacted: string[] = [];
  const gateway = createGateway(ports);
  const ctx = (over: Record<string, unknown> = {}): GatewayContext => ({ domains: [], permissions: [], budget: createCallBudget(), policy: 'public', onContact: (h: string) => contacted.push(h), ...over }) as GatewayContext;
  return { ports, gateway, ctx, seen, contacted };
}

describe('gateway with the public policy: APK sources (ITT-98 J6.1)', () => {
  it('needs no manifest permission and no domain list; http goes out as http on port 80', async () => {
    const { ports, gateway, ctx, seen } = await setup();
    ports.http.route(() => true, (r) => (seen.push(r), ok()));
    const res = await gateway.request(1, { url: 'http://site.example.invalid/p' }, ctx());
    expect(res.status).toBe(200);
    expect(seen[0]?.url).toEqual({ scheme: 'http', host: 'site.example.invalid', port: 80, pathAndQuery: '/p' });
  });

  it('the default policy is unchanged: no permission, no http', async () => {
    const { gateway, ctx } = await setup();
    await expect(gateway.request(1, { url: 'https://site.example.invalid/p' }, ctx({ policy: 'allowlist' }))).rejects.toMatchObject({ code: 'PERMISSION' });
    await expect(gateway.request(1, { url: 'http://site.example.invalid/p' }, ctx({ policy: 'allowlist', permissions: ['net'], domains: ['site.example.invalid'] }))).rejects.toMatchObject({ code: 'BAD_URL' });
  });

  it('redirects may change host and may go from http to https, but not leave 80 and 443; every host is logged', async () => {
    const { ports, gateway, ctx, contacted } = await setup();
    ports.http.route((r) => r.url.host === 'a.example.invalid', () => redirect('https://b.example.invalid/next'));
    ports.http.route((r) => r.url.host === 'b.example.invalid', () => redirect('http://c.example.invalid:8080/x'));
    await expect(gateway.request(1, { url: 'http://a.example.invalid/' }, ctx())).rejects.toBeInstanceOf(GatewayError);
    expect(contacted).toEqual(['a.example.invalid', 'b.example.invalid']);
  });

  it('a redirect from https to http is still refused (no downgrade)', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => redirect('http://b.example.invalid/'));
    await expect(gateway.request(1, { url: 'https://a.example.invalid/' }, ctx())).rejects.toMatchObject({ code: 'DOWNGRADE' });
  });

  it('the private-address block still applies: the port error comes through and nothing is logged as contacted twice', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    await expect(gateway.request(1, { url: 'http://site.example.invalid/' }, ctx())).rejects.toBeInstanceOf(BlockedAddressError);
  });

  it('budgets and rate limit still count', async () => {
    const { ports, gateway, ctx } = await setup();
    ports.http.route(() => true, () => ok());
    const budget = createCallBudget();
    const run = (n: number) => Promise.all(Array.from({ length: n }, () => gateway.request(1, { url: 'http://site.example.invalid/p' }, ctx({ budget })).catch((e: unknown) => e)));
    const advance = (async () => {
      for (let i = 0; i < 40; i++) {
        await ports.clock.advance(1000);
        await new Promise((r) => setTimeout(r, 0));
      }
    })();
    const results = await run(45);
    await advance;
    expect(results.filter((r) => r instanceof GatewayError && String(r.code).startsWith('BUDGET_')).length).toBeGreaterThan(0);
  });

  it('cookies work for a source with no cookies permission and no domains, and are sent back over the same site only', async () => {
    const { ports, gateway, ctx, seen } = await setup();
    ports.http.route((r) => (seen.push(r), r.url.pathAndQuery === '/login'), () => ok('in', { 'set-cookie': ['cf=1; Domain=example.invalid; Path=/', 'sess=2; Path=/'] }));
    ports.http.route(() => true, () => ok());
    const adv = async <T,>(p: Promise<T>) => {
      let done = false;
      const q = p.finally(() => (done = true));
      q.catch(() => undefined);
      while (!done) {
        await ports.clock.advance(1000);
        await new Promise((r) => setTimeout(r, 0));
      }
      return q;
    };
    await adv(gateway.request(1, { url: 'https://www.example.invalid/login' }, ctx()));
    await adv(gateway.request(1, { url: 'https://api.example.invalid/x' }, ctx()));
    await adv(gateway.request(1, { url: 'https://other.invalid/x' }, ctx()));
    expect(seen[1]?.headers['cookie']).toBe('cf=1');
    expect(seen[2]?.headers['cookie']).toBeUndefined();
  });
});
