import { describe, expect, it } from 'vitest';
import { createFakePorts, type FakePorts } from '../testing/fakes';
import type { HttpUrl } from '../ports';
import { createCookieJar, MAX_COOKIES_PER_SOURCE, MAX_COOKIE_BYTES } from './cookie-jar';

const u = (host: string, path = '/'): HttpUrl => ({ scheme: 'https', host, port: 443, pathAndQuery: path });
const DOMAINS = ['*.example.invalid', 'other.invalid'];

async function setup() {
  const ports = createFakePorts();
  await ports.db.exec('PRAGMA foreign_keys = ON');
  await ports.db.exec(
    "CREATE TABLE source (id INTEGER PRIMARY KEY); CREATE TABLE source_cookie_jar (source_id INTEGER PRIMARY KEY REFERENCES source(id) ON DELETE CASCADE, blob TEXT NOT NULL, updated_at INTEGER NOT NULL); INSERT INTO source(id) VALUES (1),(2);",
  );
  const jar = (id = 1, domains = DOMAINS) => createCookieJar(ports, id, domains);
  return { ports, jar };
}
const header = (jar: ReturnType<typeof createCookieJar>, url: HttpUrl, scheme: 'https' | 'http' = 'https') => jar.cookieHeaderFor(url, scheme);

describe('cookie jar', () => {
  it('stores and returns a simple cookie', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc']);
    expect(await header(j, u('a.example.invalid'))).toBe('sid=abc');
    expect(await header(j, u('other.invalid'))).toBeNull();
  });

  it('a host-only cookie is not sent to a sibling subdomain or a child', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc']);
    expect(await header(j, u('b.example.invalid'))).toBeNull();
    expect(await header(j, u('x.a.example.invalid'))).toBeNull();
  });

  it('a Domain cookie is sent to subdomains and to the domain itself', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc; Domain=example.invalid']);
    expect(await header(j, u('b.example.invalid'))).toBe('sid=abc');
    expect(await header(j, u('x.a.example.invalid'))).toBe('sid=abc');
    expect(await header(j, u('other.invalid'))).toBeNull();
  });

  it('a leading dot in Domain is ignored and the domain is case-insensitive', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc; Domain=.EXAMPLE.invalid']);
    expect(await header(j, u('b.example.invalid'))).toBe('sid=abc');
  });

  it('a Domain cookie for a bare TLD is dropped', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc; Domain=invalid']);
    expect(await header(j, u('a.example.invalid'))).toBeNull();
  });

  it('a Domain cookie that is not a suffix of the request host is dropped', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc; Domain=other.invalid']);
    expect(await header(j, u('other.invalid'))).toBeNull();
    expect(await header(j, u('a.example.invalid'))).toBeNull();
  });

  it("a Domain cookie outside the source's domains is dropped", async () => {
    const { jar } = await setup();
    const j = jar(1, ['a.example.invalid']);
    await j.store(u('a.example.invalid'), ['sid=abc; Domain=example.invalid']);
    expect(await header(j, u('a.example.invalid'))).toBeNull();
  });

  it('Path matching: a cookie is sent for its path and below only', async () => {
    const { jar } = await setup();
    const j = jar();
    const url = u('a.example.invalid', '/app/page');
    await j.store(url, ['p=1; Path=/app', 'q=2; Path=/other', 'r=3']);
    // r=3 has no Path attribute: its default path is the directory of /app/page, which is /app
    expect(await header(j, u('a.example.invalid', '/app'))).toBe('p=1; r=3');
    expect(await header(j, u('a.example.invalid', '/app/x/y?z=1'))).toBe('p=1; r=3');
    expect(await header(j, u('a.example.invalid', '/application'))).toBeNull();
    expect(await header(j, u('a.example.invalid', '/other'))).toBe('q=2');
    expect(await header(j, u('a.example.invalid', '/app/z'))).toBe('p=1; r=3');
  });

  it('longer paths come first', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['a=1; Path=/', 'b=2; Path=/x/y', 'c=3; Path=/x']);
    expect(await header(j, u('a.example.invalid', '/x/y/z'))).toBe('b=2; c=3; a=1');
  });

  it('a later cookie with the same name, domain and path replaces the earlier one', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=one']);
    await j.store(u('a.example.invalid'), ['sid=two']);
    expect(await header(j, u('a.example.invalid'))).toBe('sid=two');
  });

  it('Max-Age beats Expires', async () => {
    const { ports, jar } = await setup();
    const j = jar();
    const farFuture = new Date(ports.clock.now().getTime() + 10 * 86_400_000).toUTCString();
    await j.store(u('a.example.invalid'), [`keep=1; Max-Age=3600; Expires=${new Date(ports.clock.now().getTime() - 1000).toUTCString()}`, `drop=1; Max-Age=0; Expires=${farFuture}`]);
    expect(await header(j, u('a.example.invalid'))).toBe('keep=1');
  });

  it('Max-Age 0 or negative deletes an existing cookie', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc']);
    await j.store(u('a.example.invalid'), ['sid=; Max-Age=0']);
    expect(await header(j, u('a.example.invalid'))).toBeNull();
    await j.store(u('a.example.invalid'), ['t=1']);
    await j.store(u('a.example.invalid'), ['t=1; Max-Age=-5']);
    expect(await header(j, u('a.example.invalid'))).toBeNull();
  });

  it('an Expires date in the past deletes, one in the future keeps', async () => {
    const { ports, jar } = await setup();
    const j = jar();
    const at = (ms: number) => new Date(ports.clock.now().getTime() + ms).toUTCString();
    await j.store(u('a.example.invalid'), [`old=1; Expires=${at(-1000)}`, `new=1; Expires=${at(60_000)}`]);
    expect(await header(j, u('a.example.invalid'))).toBe('new=1');
  });

  it('an expired cookie is never sent (fake clock)', async () => {
    const { ports, jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc; Max-Age=10']);
    expect(await header(j, u('a.example.invalid'))).toBe('sid=abc');
    await ports.clock.advance(10_001);
    expect(await header(j, u('a.example.invalid'))).toBeNull();
  });

  it('a cookie that expires between two calls is gone on the second', async () => {
    const { ports, jar } = await setup();
    await jar().store(u('a.example.invalid'), ['sid=abc; Max-Age=5']);
    expect(await header(jar(), u('a.example.invalid'))).toBe('sid=abc');
    await ports.clock.advance(5_001);
    expect(await header(jar(), u('a.example.invalid'))).toBeNull();
  });

  it('a Secure cookie is not returned for http', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['s=1; Secure', 'p=2']);
    expect(await header(j, u('a.example.invalid'), 'http')).toBe('p=2');
    expect(await header(j, u('a.example.invalid'), 'https')).toBe('s=1; p=2');
  });

  it('SameSite and HttpOnly are parsed and ignored', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['s=1; SameSite=Strict; HttpOnly']);
    expect(await header(j, u('a.example.invalid'))).toBe('s=1');
  });

  it('malformed Set-Cookie values are ignored', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['', 'novalue', '=x', ';;;', 'ok=1']);
    expect(await header(j, u('a.example.invalid'))).toBe('ok=1');
  });

  it('the 51st cookie and a 5 KB cookie are dropped', async () => {
    const { jar } = await setup();
    const j = jar();
    const many = Array.from({ length: MAX_COOKIES_PER_SOURCE + 1 }, (_, i) => `c${i}=v`);
    await j.store(u('a.example.invalid'), [...many, `big=${'x'.repeat(5 * 1024)}`]);
    const sent = (await header(j, u('a.example.invalid'))) ?? '';
    expect(sent.split('; ').length).toBe(MAX_COOKIES_PER_SOURCE);
    expect(sent).not.toContain('c50=');
    expect(sent).not.toContain('big=');
    expect(MAX_COOKIE_BYTES).toBe(4096);
  });

  it('replacing an existing cookie still works when the jar is full', async () => {
    const { jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), Array.from({ length: MAX_COOKIES_PER_SOURCE }, (_, i) => `c${i}=v`));
    await j.store(u('a.example.invalid'), ['c0=new']);
    expect(((await header(j, u('a.example.invalid'))) ?? '').startsWith('c0=new')).toBe(true);
  });

  it('the stored blob is not readable without the key and contains no cookie name in clear', async () => {
    const { ports, jar } = await setup();
    await jar().store(u('a.example.invalid'), ['very_secret_name=very_secret_value']);
    const [row] = await ports.db.query<{ blob: string }>('SELECT blob FROM source_cookie_jar WHERE source_id = 1');
    const raw = Buffer.from(row?.blob ?? '', 'base64').toString('latin1');
    expect(row?.blob).not.toContain('very_secret');
    expect(raw).not.toContain('very_secret');
    // the key is in SecretPort, 32 bytes of base64
    const key = await ports.secrets.get('cookie-jar-key');
    expect(Buffer.from(key ?? '', 'base64').length).toBe(32);
    // losing the key makes the jar unreadable: it is treated as empty, never as an error
    await ports.secrets.delete('cookie-jar-key');
    expect(await header(jar(), u('a.example.invalid'))).toBeNull();
  });

  it('a corrupted blob is treated as an empty jar', async () => {
    const { ports, jar } = await setup();
    await jar().store(u('a.example.invalid'), ['sid=abc']);
    await ports.db.exec("UPDATE source_cookie_jar SET blob = 'AAAA' WHERE source_id = 1");
    expect(await header(jar(), u('a.example.invalid'))).toBeNull();
    await jar().store(u('a.example.invalid'), ['sid=fresh']);
    expect(await header(jar(), u('a.example.invalid'))).toBe('sid=fresh');
  });

  it('a nonce is generated per write', async () => {
    const { ports, jar } = await setup();
    await jar().store(u('a.example.invalid'), ['sid=abc']);
    const first = (await ports.db.query<{ blob: string }>('SELECT blob FROM source_cookie_jar'))[0]?.blob;
    await jar().store(u('a.example.invalid'), ['sid=abc']);
    const second = (await ports.db.query<{ blob: string }>('SELECT blob FROM source_cookie_jar'))[0]?.blob;
    expect(first?.slice(0, 32)).not.toBe(second?.slice(0, 32));
  });

  it("source A cannot read source B's jar", async () => {
    const { jar } = await setup();
    await jar(1).store(u('a.example.invalid'), ['sid=abc']);
    expect(await header(jar(2), u('a.example.invalid'))).toBeNull();
    expect(await header(jar(1), u('a.example.invalid'))).toBe('sid=abc');
  });

  it('clear removes the jar', async () => {
    const { ports, jar } = await setup();
    const j = jar();
    await j.store(u('a.example.invalid'), ['sid=abc']);
    await j.clear();
    expect(await header(j, u('a.example.invalid'))).toBeNull();
    expect(await ports.db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
  });

  it('removing the source removes its jar', async () => {
    const { ports, jar } = await setup();
    await jar(1).store(u('a.example.invalid'), ['sid=abc']);
    await ports.db.exec('DELETE FROM source WHERE id = 1');
    expect(await ports.db.query('SELECT * FROM source_cookie_jar')).toEqual([]);
  });
});

export type { FakePorts };
