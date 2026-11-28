import { BlockedAddressError, BodyTooLargeError, HttpTimeoutError, type HttpPort, type HttpRequest } from '../../ports';
import type { TestApi } from './test-api';

/**
 * DEBUG-only test hook (amendments F): for exactly this hostname, adapters connect to `ip:port` over plain http with
 * `Host: hostname`, bypassing DNS and the private-address block. Nothing else is affected. Release builds contain no
 * trace of it.
 */
export type FixtureOverride = { hostname: string; ip: string; port: number };

export type HttpContractEnv = { fixtureHostname: string; fixtureIp: string; fixturePort: number };

/**
 * Behaviour every HttpPort must have. `make` builds an adapter that knows `fixture`; the suite talks to the
 * fixture server (`startFixtureServer`) through it, so it runs unchanged on Node and on a device.
 */
export function runHttpPortContract(make: (o: { fixture: FixtureOverride }) => Promise<HttpPort>, t: TestApi, env: HttpContractEnv): void {
  const { describe, it, expect } = t;
  const fixture: FixtureOverride = { hostname: env.fixtureHostname, ip: env.fixtureIp, port: env.fixturePort };
  const req = (pathAndQuery: string, over: Partial<HttpRequest> & { host?: string; port?: number } = {}): HttpRequest => {
    const { host, port, ...rest } = over;
    return { url: { scheme: 'https', host: host ?? env.fixtureHostname, port: port ?? 443, pathAndQuery }, method: 'GET', headers: {}, timeoutMs: 5000, ...rest };
  };
  const text = (b: Uint8Array) => new TextDecoder().decode(b);

  describe('HttpPort contract', () => {
    it('GET returns status, headers and body', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/echo', { headers: { 'x-probe': 'yes' } }));
      expect(res.status).toBe(200);
      const echoed = JSON.parse(text(res.body)) as Record<string, string>;
      expect(echoed['x-probe']).toBe('yes');
    });

    it('status codes are returned, not thrown', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/status?code=404'));
      expect(res.status).toBe(404);
    });

    it('redirects are not followed by the port', async () => {
      const http = await make({ fixture });
      const target = 'https://elsewhere.example.invalid/x';
      const res = await http.request(req(`/redirect?to=${encodeURIComponent(target)}`));
      expect(res.status).toBe(302);
      const location = Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'location')?.[1];
      expect(location).toEqual([target]);
    });

    it('a POST body arrives intact, binary included', async () => {
      const http = await make({ fixture });
      const body = new Uint8Array([0, 1, 2, 250, 251, 255]);
      const res = await http.request(req('/echo-body', { method: 'POST', body }));
      expect(Array.from(res.body)).toEqual(Array.from(body));
    });

    it('several Set-Cookie headers stay separate values', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/cookies'));
      const values = Object.entries(res.headers).find(([k]) => k.toLowerCase() === 'set-cookie')?.[1];
      expect(values).toEqual(['a=1; Path=/', 'b=2; Path=/x']);
    });

    it('the cookie header set by core is sent, while headers the adapter owns are not (security review S1-02)', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/echo', { headers: { cookie: 'sid=abc; theme=dark', 'x-test': 'yes', 'content-length': '999', 'transfer-encoding': 'chunked', 'proxy-authorization': 'x' } }));
      const seen = JSON.parse(new TextDecoder().decode(res.body)) as Record<string, string>;
      expect(seen['cookie']).toBe('sid=abc; theme=dark');
      expect(seen['x-test']).toBe('yes');
      expect(seen['transfer-encoding']).toBe(undefined);
      expect(seen['proxy-authorization']).toBe(undefined);
      expect(seen['content-length'] === '999').toBe(false);
    });

    it('a timeout throws HttpTimeoutError', async () => {
      const http = await make({ fixture });
      await expect(http.request(req('/slow?ms=2000', { timeoutMs: 150 }))).rejects.toThrow(HttpTimeoutError);
    });

    it('a body over 10 MB throws BodyTooLargeError', async () => {
      const http = await make({ fixture });
      await expect(http.request(req(`/big?bytes=${10 * 1024 * 1024 + 1}`, { timeoutMs: 20_000 }))).rejects.toThrow(BodyTooLargeError);
    });

    it('saveTo returns an empty body', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/big?bytes=1000', { saveTo: 'contract/saved.bin' }));
      expect(res.status).toBe(200);
      expect(res.body.length).toBe(0);
    });

    it('an already aborted signal rejects', async () => {
      const http = await make({ fixture });
      const ac = new AbortController();
      ac.abort();
      await expect(http.request(req('/echo'), { signal: ac.signal })).rejects.toThrow();
    });

    it('aborting in flight rejects', async () => {
      const http = await make({ fixture });
      const ac = new AbortController();
      const pending = http.request(req('/slow?ms=3000', { timeoutMs: 10_000 }), { signal: ac.signal });
      setTimeout(() => ac.abort(), 50);
      await expect(pending).rejects.toThrow();
    });

    // Cookie is deliberately not checked here: core's gateway removes source-supplied cookies before the port sees the
    // request and adds the jar's own, so the port must forward `cookie` (see the S1-02 test below).
    it('a Host header supplied by the caller is not forwarded', async () => {
      const http = await make({ fixture });
      const res = await http.request(req('/echo', { headers: { Host: 'evil.example.invalid', 'x-probe': '1' } }));
      const echoed = JSON.parse(text(res.body)) as Record<string, string>;
      expect(String(echoed['host']).includes('evil')).toBe(false);
      expect(echoed['x-probe']).toBe('1');
    });

    it('a port other than 443 is rejected', async () => {
      const http = await make({ fixture });
      await expect(http.request(req('/echo', { port: 8443 }))).rejects.toThrow();
    });

    it('with no matching override, loopback and LAN stay blocked', async () => {
      const http = await make({ fixture: { hostname: 'unrelated.example.invalid', ip: env.fixtureIp, port: env.fixturePort } });
      await expect(http.request(req('/echo', { host: 'localhost' }))).rejects.toThrow(BlockedAddressError);
      await expect(http.request(req('/echo', { host: env.fixtureIp }))).rejects.toThrow(BlockedAddressError);
      await expect(http.request(req('/echo'))).rejects.toThrow(); // the fixture host is not special without its override
    });
  });
}
