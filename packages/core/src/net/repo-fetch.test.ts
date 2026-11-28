import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, BlockedAddressError } from '../ports';
import { RepoFetchError } from '../sources/errors';
import { createFakePorts } from '../testing/fakes';
import { fetchRepoResource } from './repo-fetch';
import { formatUrl, parseStrictUrl } from './url';

const reply = (status: number, body: Uint8Array | string = '', headers: Record<string, string[]> = {}) => ({
  status,
  headers,
  body: typeof body === 'string' ? new TextEncoder().encode(body) : body,
});
const redirectTo = (loc: string, status = 302) => reply(status, '', { Location: [loc] });

function setup() {
  const ports = createFakePorts();
  return { ports, http: ports.http, url: parseStrictUrl('https://r.example.invalid/a') };
}

describe('fetchRepoResource', () => {
  it('follows a redirect and reports the final url', async () => {
    const { ports, http, url } = setup();
    http.route((r) => r.url.pathAndQuery === '/a', () => redirectTo('https://cdn.example.invalid/b'));
    http.route((r) => r.url.host === 'cdn.example.invalid', () => reply(200, 'hello'));
    const out = await fetchRepoResource(ports, url);
    expect(formatUrl(out.finalUrl)).toBe('https://cdn.example.invalid/b');
    expect(new TextDecoder().decode(out.body)).toBe('hello');
    expect(out.status).toBe(200);
  });

  it('resolves a relative Location and accepts every redirect status', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const { ports, http, url } = setup();
      http.route((r) => r.url.pathAndQuery === '/a', () => redirectTo('/moved', status));
      http.route((r) => r.url.pathAndQuery === '/moved', () => reply(200, 'ok'));
      expect(formatUrl((await fetchRepoResource(ports, url)).finalUrl)).toBe('https://r.example.invalid/moved');
    }
  });

  it('only ever sends GET and passes the accept header', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => reply(200, 'x'));
    await fetchRepoResource(ports, url, { accept: 'application/json' });
    expect(http.calls[0]?.method).toBe('GET');
    expect(http.calls[0]?.headers['accept']).toBe('application/json');
  });

  it('rejects a redirect to http', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => redirectTo('http://r.example.invalid/b'));
    await expect(fetchRepoResource(ports, url)).rejects.toMatchObject({ name: 'RepoFetchError', code: 'DOWNGRADE' });
  });

  it('stops after 5 redirects with TOO_MANY_REDIRECTS', async () => {
    const { ports, http, url } = setup();
    let n = 0;
    http.route(() => true, () => redirectTo(`/hop${++n}`));
    await expect(fetchRepoResource(ports, url)).rejects.toMatchObject({ code: 'TOO_MANY_REDIRECTS' });
    expect(http.calls.length).toBe(6);
  });

  it('a redirect without a usable Location is an HTTP_STATUS error', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => reply(302));
    await expect(fetchRepoResource(ports, url)).rejects.toMatchObject({ code: 'HTTP_STATUS' });
  });

  it('a body over 10 MB throws BodyTooLargeError', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => reply(200, new Uint8Array(10 * 1024 * 1024 + 1)));
    await expect(fetchRepoResource(ports, url)).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it('maxBytes lowers the cap', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => reply(200, new Uint8Array(100)));
    await expect(fetchRepoResource(ports, url, { maxBytes: 99 })).rejects.toBeInstanceOf(BodyTooLargeError);
  });

  it('maps 404 to NOT_FOUND, other statuses to HTTP_STATUS and transport failures to NETWORK', async () => {
    const a = setup();
    a.http.route(() => true, () => reply(404));
    await expect(fetchRepoResource(a.ports, a.url)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const b = setup();
    b.http.route(() => true, () => reply(503));
    await expect(fetchRepoResource(b.ports, b.url)).rejects.toMatchObject({ code: 'HTTP_STATUS' });
    const c = setup();
    c.http.route(() => true, () => {
      throw new Error('socket hang up');
    });
    const err = await fetchRepoResource(c.ports, c.url).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(RepoFetchError);
    expect((err as RepoFetchError).code).toBe('NETWORK');
  });

  it('a blocked address propagates unchanged', async () => {
    const { ports, http, url } = setup();
    http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    await expect(fetchRepoResource(ports, url)).rejects.toBeInstanceOf(BlockedAddressError);
  });
});
