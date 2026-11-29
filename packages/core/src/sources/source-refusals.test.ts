import { describe, expect, it } from 'vitest';
import { createCore } from '../core';
import { classifyError } from '../library/connectivity';
import { BlockedAddressError, InsecureAddressError } from '../ports';
import { createFakeJvm } from '../testing/fake-jvm';
import { createFakePorts } from '../testing/fakes';
import { SourceError } from './errors';

// An Android extension that cannot reach its site usually reports its own, vague message ("Unable to resolve host"). The
// reason the app refused the request is known only here, so it travels on the SourceError as a stable code.
const req = (callId: string, url: string) => ({ callId, pkg: 'com.example.ext', sourceKey: '42', method: 'GET', url, headers: {} });
const sig = () => ({ signal: new AbortController().signal });

async function setup() {
  const ports = createFakePorts();
  const jvm = createFakeJvm('running');
  ports.jvm = jvm;
  const core = await createCore(ports, { reloadPackages: false });
  await ports.db.exec("INSERT INTO source_pkg(id,pkg_id,version,sdk,sha256,content_warning,domains_json,perms_json,signing_key,trusted_at,backend) VALUES (1,'com.example.ext',1,15,'x','safe','[]','[]','k',5,'jvm')");
  await ports.db.exec("INSERT INTO source(id,source_pkg_id,key,name,lang,home_url) VALUES (1,1,'42','S','en','https://www.site.example.invalid/')");
  /** One call: the extension makes the given request, ignores the failure and reports a vague message of its own. */
  const failWith = async (url: string, message = 'Unable to resolve host') => {
    jvm.onCall = async (c) => {
      const net = jvm.networkHandler as NonNullable<typeof jvm.networkHandler>;
      await net(req(c.callId as string, url), sig()).catch(() => undefined);
      throw new Error(message);
    };
    const p = core.sources.invoke(1, 'getPopular', [1]);
    let done = false;
    p.finally(() => (done = true)).catch(() => undefined);
    while (!done) {
      await ports.clock.advance(1000);
      await new Promise((r) => setTimeout(r, 0));
    }
    return p.then(() => null, (e: unknown) => e as SourceError);
  };
  return { ports, core, jvm, failWith };
}

describe('why a request was refused travels with the source error (ITT-99)', () => {
  it('a private address: the error keeps the extension message and carries BLOCKED_PRIVATE', async () => {
    const { ports, failWith } = await setup();
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    const e = await failWith('https://a.example.invalid/x');
    expect(e).toBeInstanceOf(SourceError);
    expect(e).toMatchObject({ message: 'Unable to resolve host', code: 'BLOCKED_PRIVATE' });
  });

  it('plain http that this device cannot do carries INSECURE_ADDRESS', async () => {
    const { ports, failWith } = await setup();
    ports.http.route(() => true, () => {
      throw new InsecureAddressError();
    });
    expect(await failWith('http://a.example.invalid/x')).toMatchObject({ code: 'INSECURE_ADDRESS' });
  });

  it('a host outside the allowed set in strict mode carries BLOCKED_STRICT', async () => {
    const { ports, core, failWith } = await setup();
    ports.http.route(() => true, () => ({ status: 200, headers: {}, body: new Uint8Array([1]) }));
    await core.sources.setJvmStrictMode(true);
    expect(await failWith('https://elsewhere.example.org/x')).toMatchObject({ code: 'BLOCKED_STRICT' });
  });

  it('a redirect to an unencrypted address carries DOWNGRADE', async () => {
    const { ports, failWith } = await setup();
    ports.http.route(() => true, () => ({ status: 302, headers: { location: ['http://other.example.invalid/'] }, body: new Uint8Array() }));
    expect(await failWith('https://a.example.invalid/x')).toMatchObject({ code: 'DOWNGRADE' });
  });

  it('an extension failure with no refusal keeps the plain code and its own message', async () => {
    const { ports, failWith } = await setup();
    ports.http.route(() => true, () => ({ status: 200, headers: {}, body: new Uint8Array([1]) }));
    const e = await failWith('https://a.example.invalid/x', 'Set Tachidesk server url in extension settings');
    expect(e).toMatchObject({ message: 'Set Tachidesk server url in extension settings', code: 'SOURCE_ERROR' });
  });

  it('a refusal in one call does not colour the next call', async () => {
    const { ports, failWith } = await setup();
    let refuse = true;
    ports.http.route(() => true, () => {
      if (refuse) throw new BlockedAddressError();
      return { status: 200, headers: {}, body: new Uint8Array([1]) };
    });
    expect(await failWith('https://a.example.invalid/x')).toMatchObject({ code: 'BLOCKED_PRIVATE' });
    refuse = false;
    expect(await failWith('https://a.example.invalid/x')).toMatchObject({ code: 'SOURCE_ERROR' });
  });

  it('the UI class of a refused call is blocked, not a generic source problem', async () => {
    const { ports, failWith } = await setup();
    ports.http.route(() => true, () => {
      throw new BlockedAddressError();
    });
    expect(classifyError(await failWith('https://a.example.invalid/x'))).toBe('blocked');
    expect(classifyError(new SourceError('x', { code: 'BLOCKED_STRICT' }))).toBe('blocked');
    expect(classifyError(new SourceError('x'))).toBe('source');
  });
});
